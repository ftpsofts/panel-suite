<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Pdo;

use DateTimeImmutable;
use DateTimeZone;
use PanelSuite\Core\Contracts\IdempotencyLedgerPort;
use PanelSuite\Core\Contracts\IdempotencyLookup;
use PDO;

final readonly class PdoIdempotencyLedger implements IdempotencyLedgerPort
{
    public function __construct(private PDO $pdo) {}

    public function acquireOrReplay(string $scopeKey, string $idempotencyKey, string $payloadHash, int $ttlSeconds = 86400): IdempotencyLookup
    {
        $stmt = $this->pdo->prepare('SELECT payload_hash, status, domain_revision, outcome_json FROM ps_idempotency_ledger WHERE scope_key = ? AND idempotency_key = ? LIMIT 1');
        $stmt->execute([$scopeKey, $idempotencyKey]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (is_array($row)) {
            if ((string) $row['payload_hash'] !== $payloadHash) {
                return new IdempotencyLookup('payload_mismatch');
            }
            if ((string) $row['status'] === 'committed') {
                return new IdempotencyLookup('committed', json_decode((string) $row['outcome_json'], true, 512, JSON_THROW_ON_ERROR), (int) $row['domain_revision']);
            }

            return new IdempotencyLookup('reserved');
        }
        $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $exp = $now->modify("+{$ttlSeconds} seconds");
        $this->pdo->prepare('INSERT INTO ps_idempotency_ledger (scope_key, idempotency_key, payload_hash, status, domain_revision, outcome_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$scopeKey, $idempotencyKey, $payloadHash, 'in_flight', 0, '{}', $now->format('Y-m-d\TH:i:s\Z'), $exp->format('Y-m-d\TH:i:s\Z')]);

        return new IdempotencyLookup('reserved');
    }

    public function commitOutcome(string $scopeKey, string $idempotencyKey, int $domainRevision, array $outcome): void
    {
        $this->pdo->prepare('UPDATE ps_idempotency_ledger SET status = ?, domain_revision = ?, outcome_json = ? WHERE scope_key = ? AND idempotency_key = ?')
            ->execute(['committed', $domainRevision, json_encode($outcome, JSON_THROW_ON_ERROR), $scopeKey, $idempotencyKey]);
    }
}
