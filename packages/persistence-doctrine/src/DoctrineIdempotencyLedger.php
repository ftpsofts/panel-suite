<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Doctrine;

use DateTimeImmutable;
use DateTimeZone;
use Doctrine\DBAL\Connection;
use PanelSuite\Core\Contracts\IdempotencyLedgerPort;
use PanelSuite\Core\Contracts\IdempotencyLookup;

/**
 * Doctrine DBAL idempotency ledger colocated in the domain transaction (ADR-0003).
 */
final readonly class DoctrineIdempotencyLedger implements IdempotencyLedgerPort
{
    public function __construct(private Connection $conn) {}

    public function acquireOrReplay(
        string $scopeKey,
        string $idempotencyKey,
        string $payloadHash,
        int $ttlSeconds = 86400,
    ): IdempotencyLookup {
        $row = $this->conn->fetchAssociative(
            'SELECT payload_hash, status, domain_revision, outcome_json FROM ps_idempotency_ledger WHERE scope_key = ? AND idempotency_key = ? LIMIT 1',
            [$scopeKey, $idempotencyKey],
        );

        if ($row !== false) {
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

        $this->conn->insert('ps_idempotency_ledger', [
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

    public function commitOutcome(string $scopeKey, string $idempotencyKey, int $domainRevision, array $outcome): void
    {
        $this->conn->update(
            'ps_idempotency_ledger',
            [
                'status' => 'committed',
                'domain_revision' => $domainRevision,
                'outcome_json' => json_encode($outcome, JSON_THROW_ON_ERROR),
            ],
            [
                'scope_key' => $scopeKey,
                'idempotency_key' => $idempotencyKey,
            ],
        );
    }
}
