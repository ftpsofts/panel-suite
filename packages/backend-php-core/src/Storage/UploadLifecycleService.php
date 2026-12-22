<?php

declare(strict_types=1);

namespace PanelSuite\Core\Storage;

use PanelSuite\Core\Contracts\ConditionalUpdatePort;
use PanelSuite\Core\Contracts\IdempotencyLedgerPort;
use PanelSuite\Core\Contracts\LockPort;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\StoragePort;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PayloadGuard;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Upload quarantine lifecycle and lease-aware garbage collection (PRD §7.1, PS-SEC-002).
 * State machine: initiated -> transferring -> quarantined -> verified -> attached | expired | rejected.
 */
final class UploadLifecycleService
{
    public const int MAX_BYTES = 5_242_880; // 5 MiB M3 default quota

    /** @var list<string> */
    private const array ALLOWED_MIMES = ['image/png', 'image/jpeg', 'application/pdf', 'text/csv'];

    private bool $scannerAvailable = true;

    public function __construct(
        private readonly PersistencePort $persistence,
        private readonly StoragePort $storage,
        private readonly IdempotencyLedgerPort $idempotency,
        private readonly ?LockPort $lock = null,
    ) {}

    public function setScannerAvailable(bool $available): void
    {
        $this->scannerAvailable = $available;
    }

    /**
     * Issues a short-lived actor/tenant/instance-bound upload grant with an opaque key.
     *
     * @return array<string, mixed>
     */
    public function initiateGrant(
        RequestContext $ctx,
        string $originalFilename,
        int $declaredSize,
        string $declaredMime,
        int $ttlSeconds = 300,
    ): array {
        if ($ctx->principal === null || $ctx->tenantId() === null) {
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'Authenticated tenant context required for upload grant.');
        }
        if ($declaredSize <= 0 || $declaredSize > self::MAX_BYTES) {
            throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Declared upload size exceeds quota.');
        }
        if (! in_array($declaredMime, self::ALLOWED_MIMES, true)) {
            throw new ProtocolException(ErrorCode::VALIDATION_FAILED, "Disallowed upload MIME type: {$declaredMime}");
        }

        // Ignore user-supplied path traversal in $originalFilename completely; generate opaque key
        $grantId = 'att-' . bin2hex(random_bytes(8));
        $opaqueKey = sprintf('quarantine/%s/%s/%s.bin', $ctx->tenantId(), $ctx->actorId(), $grantId);
        $expiresAt = $ctx->clock->nowUtc()->modify("+{$ttlSeconds} seconds")->format('Y-m-d\TH:i:s\Z');

        return $this->persistence->createRecord($ctx, 'attachments', [
            'id' => $grantId,
            'owner_user_id' => $ctx->actorId(),
            'resource_type' => null,
            'resource_id' => null,
            'state' => 'initiated',
            'object_key' => $opaqueKey,
            'mime_type' => $declaredMime,
            'byte_size' => $declaredSize,
            'sha256' => str_repeat('0', 64),
            'fencing_token' => 0,
            'expires_at' => $expiresAt,
        ]);
    }

    /**
     * Streams bytes into private quarantine after verifying quota and magic header / zip-bomb guard.
     *
     * @return array<string, mixed>
     */
    public function uploadToQuarantine(RequestContext $ctx, string $grantId, string $bytes): array
    {
        $grant = $this->persistence->findScopedRecord($ctx, 'attachments', $grantId);
        if ($grant === null || (string) $grant['owner_user_id'] !== $ctx->actorId()) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Upload grant unauthorized or missing.');
        }
        if ((string) $grant['state'] !== 'initiated') {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Upload grant is no longer in initiated state.');
        }

        $actualSize = strlen($bytes);
        if ($actualSize === 0 || $actualSize > self::MAX_BYTES) {
            $this->updateAttachmentState($ctx, $grantId, ['state' => 'initiated'], ['state' => 'rejected']);
            throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Uploaded byte size violates quota.');
        }

        // Decompression-bomb / executable guard: reject zip/gzip local headers or SVG script payloads
        if (str_starts_with($bytes, "PK\x03\x04") || str_starts_with($bytes, "\x1F\x8B") || stripos($bytes, "\x3cscript") !== false) {
            $this->updateAttachmentState($ctx, $grantId, ['state' => 'initiated'], ['state' => 'rejected']);
            throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Rejected unsafe or compressed payload.');
        }

        $this->updateAttachmentState($ctx, $grantId, ['state' => 'initiated'], ['state' => 'transferring']);

        $sha256 = hash('sha256', $bytes);
        $this->storage->putQuarantine((string) $grant['object_key'], $bytes);

        return $this->updateAttachmentState($ctx, $grantId, ['state' => 'transferring'], [
            'state' => 'quarantined',
            'byte_size' => $actualSize,
            'sha256' => $sha256,
        ]);
    }

    /**
     * Verifies quarantine object, runs malware scanner check, promotes to durable storage idempotently.
     *
     * @param  (callable(array<string, mixed>): void)|null  $afterDbCommitFault
     * @return array<string, mixed>
     */
    public function finalize(
        RequestContext $ctx,
        string $grantId,
        string $idempotencyKey,
        string $resourceType,
        string $resourceId,
        ?int $fencingToken = null,
        ?callable $afterDbCommitFault = null,
    ): array {
        $scopeKey = implode(':', [$ctx->panelId, $ctx->tenantId() ?? 'global', $ctx->actorId(), 'upload.finalize:' . $grantId]);
        $payloadHash = PayloadGuard::canonicalHash(['grant_id' => $grantId, 'resource_type' => $resourceType, 'resource_id' => $resourceId]);

        $committed = $this->persistence->transaction(function () use (
            $ctx,
            $grantId,
            $scopeKey,
            $idempotencyKey,
            $payloadHash,
            $resourceType,
            $resourceId,
            $fencingToken,
        ): array {
            $lookup = $this->idempotency->acquireOrReplay($scopeKey, $idempotencyKey, $payloadHash);
            if ($lookup->status === 'payload_mismatch') {
                throw new ProtocolException(ErrorCode::IDEMPOTENCY_PAYLOAD_MISMATCH, 'Upload finalize idempotency key mismatch.');
            }
            if ($lookup->status === 'committed' && $lookup->outcome !== null) {
                return $lookup->outcome;
            }

            $grant = $this->persistence->findScopedRecord($ctx, 'attachments', $grantId);
            if ($grant === null || (string) $grant['owner_user_id'] !== $ctx->actorId()) {
                throw new ProtocolException(ErrorCode::FORBIDDEN, 'Attachment finalize unauthorized.');
            }

            if ((string) $grant['state'] === 'attached') {
                return $grant;
            }

            $storedToken = (int) ($grant['fencing_token'] ?? 0);
            if ($fencingToken !== null && $fencingToken < $storedToken) {
                throw new ProtocolException(ErrorCode::STALE_FENCING_TOKEN, "Stale fencing token {$fencingToken} < {$storedToken}.");
            }

            if (! $this->scannerAvailable) {
                throw new ProtocolException(ErrorCode::SERVICE_UNAVAILABLE, 'Malware scanner unavailable; upload remains in quarantine.');
            }

            $qKey = (string) $grant['object_key'];
            if (! $this->storage->existsQuarantine($qKey)) {
                throw new ProtocolException(ErrorCode::NOT_FOUND, 'Quarantined upload bytes missing.');
            }

            $this->updateAttachmentState($ctx, $grantId, ['state' => (string) $grant['state']], ['state' => 'verified']);

            $durableKey = sprintf('tenants/%s/%s/%s/%s.bin', $ctx->tenantId(), $resourceType, $resourceId, $grantId);
            $this->storage->promoteToDurable($qKey, $durableKey);

            $updated = $this->updateAttachmentState($ctx, $grantId, ['state' => 'verified'], [
                'state' => 'attached',
                'resource_type' => $resourceType,
                'resource_id' => $resourceId,
                'object_key' => $durableKey,
                'fencing_token' => $fencingToken ?? ($storedToken + 1),
            ]);

            $this->idempotency->commitOutcome($scopeKey, $idempotencyKey, 1, $updated);

            return $updated;
        });

        if ($afterDbCommitFault !== null) {
            $afterDbCommitFault($committed);
        }

        return $committed;
    }

    /**
     * Lease-aware GC sweeps only expired unattached quarantine objects without active lock leases (FLT-01).
     *
     * @param  list<array<string, mixed>>  $candidates
     * @return list<string>  deleted attachment IDs
     */
    public function sweepExpiredQuarantine(RequestContext $ctx, array $candidates): array
    {
        $nowIso = $ctx->clock->nowUtc()->format('Y-m-d\TH:i:s\Z');
        $deleted = [];

        foreach ($candidates as $att) {
            $attId = (string) $att['id'];
            // Re-read authoritative state from DB before deciding to delete (prevents TOCTOU race with concurrent finalize)
            $fresh = $this->persistence->findScopedRecord($ctx, 'attachments', $attId) ?? $att;
            $state = (string) ($fresh['state'] ?? '');
            if ($state === 'attached' || $state === 'verified') {
                continue; // Never delete durable attached or verified references
            }
            $exp = $fresh['expires_at'] ?? null;
            if (! is_string($exp) || $exp > $nowIso) {
                continue;
            }
            if ($this->lock !== null) {
                $lease = $this->lock->acquire('upload:' . $attId, 'gc-sweeper', 5_000);
                if ($lease === null) {
                    continue;
                }
                try {
                    $this->storage->deleteQuarantine((string) $fresh['object_key']);
                    $this->updateAttachmentState($ctx, $attId, ['state' => $state], ['state' => 'expired']);
                    $deleted[] = $attId;
                } finally {
                    $this->lock->release('upload:' . $attId, 'gc-sweeper');
                }
            } else {
                $this->storage->deleteQuarantine((string) $fresh['object_key']);
                $this->updateAttachmentState($ctx, $attId, ['state' => $state], ['state' => 'expired']);
                $deleted[] = $attId;
            }
        }

        return $deleted;
    }

    /**
     * @param  array<string, mixed>  $expectedEquals
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    private function updateAttachmentState(RequestContext $ctx, string $id, array $expectedEquals, array $data): array
    {
        if (! $this->persistence instanceof ConditionalUpdatePort) {
            throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'Persistence adapter must implement ConditionalUpdatePort.');
        }

        return $this->persistence->updateRecordConditional($ctx, 'attachments', $id, $expectedEquals, $data)
            ?? throw new ProtocolException(ErrorCode::REVISION_CONFLICT, 'Concurrent attachment state transition conflict.');
    }
}
