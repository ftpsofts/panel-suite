<?php

declare(strict_types=1);

namespace PanelSuite\State\Database;

use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\IdempotencyLedgerPort;
use PanelSuite\Core\Contracts\IdempotencyLookup;

/**
 * Durable DB-colocated idempotency ledger (ADR-0003).
 */
final readonly class DatabaseIdempotencyLedger implements IdempotencyLedgerPort
{
    public function __construct(
        private ConnectionInterface $db,
        private string $table = 'ps_idempotency_ledger',
    ) {}

    public function acquireOrReplay(
        string $scopeKey,
        string $idempotencyKey,
        string $payloadHash,
        int $ttlSeconds = 86400,
    ): IdempotencyLookup {
        $existing = $this->db->table($this->table)
            ->where('scope_key', '=', $scopeKey)
            ->where('idempotency_key', '=', $idempotencyKey)
            ->first();

        if ($existing !== null) {
            $row = (array) $existing;
            if ((string) $row['payload_hash'] !== $payloadHash) {
                return new IdempotencyLookup('payload_mismatch');
            }
            if ((string) $row['status'] === 'committed') {
                return new IdempotencyLookup(
                    status: 'committed',
                    outcome: json_decode((string) $row['outcome_json'], true, 512, JSON_THROW_ON_ERROR),
                    domainRevision: (int) $row['domain_revision'],
                );
            }

            return new IdempotencyLookup('reserved');
        }

        $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $expires = $now->modify("+{$ttlSeconds} seconds");

        $this->db->table($this->table)->insert([
            'scope_key' => $scopeKey,
            'idempotency_key' => $idempotencyKey,
            'payload_hash' => $payloadHash,
            'status' => 'in_flight',
            'domain_revision' => 0,
            'outcome_json' => '{}',
            'created_at' => $now->format('Y-m-d\TH:i:s\Z'),
            'expires_at' => $expires->format('Y-m-d\TH:i:s\Z'),
        ]);

        return new IdempotencyLookup('reserved');
    }

    public function commitOutcome(
        string $scopeKey,
        string $idempotencyKey,
        int $domainRevision,
        array $outcome,
    ): void {
        $this->db->table($this->table)
            ->where('scope_key', '=', $scopeKey)
            ->where('idempotency_key', '=', $idempotencyKey)
            ->update([
                'status' => 'committed',
                'domain_revision' => $domainRevision,
                'outcome_json' => json_encode($outcome, JSON_THROW_ON_ERROR),
            ]);
    }
}
