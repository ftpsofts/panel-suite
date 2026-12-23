<?php

declare(strict_types=1);

namespace PanelSuite\WordPress\State;

use DateTimeImmutable;
use DateTimeZone;
use PanelSuite\Core\Contracts\IdempotencyLedgerPort;
use PanelSuite\Core\Contracts\IdempotencyLookup;
use wpdb;

/**
 * WordPress $wpdb IdempotencyLedgerPort scoped per-blog prefix (GPL-2.0-or-later).
 */
final readonly class WpdbIdempotencyLedger implements IdempotencyLedgerPort
{
    public function __construct(private wpdb $wpdb) {}

    public function acquireOrReplay(string $scopeKey, string $idempotencyKey, string $payloadHash, int $ttlSeconds = 86400): IdempotencyLookup
    {
        $table = $this->wpdb->prefix . 'ps_idempotency_ledger';
        $row = $this->wpdb->get_row(
            (string) $this->wpdb->prepare(
                "SELECT payload_hash, status, domain_revision, outcome_json FROM {$table} WHERE scope_key = %s AND idempotency_key = %s LIMIT 1",
                [$scopeKey, $idempotencyKey],
            ),
            ARRAY_A,
        );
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
        $this->wpdb->insert($table, [
            'scope_key' => $scopeKey,
            'idempotency_key' => $idempotencyKey,
            'payload_hash' => $payloadHash,
            'status' => 'in_flight',
            'domain_revision' => 0,
            'outcome_json' => '{}',
            'created_at' => $now->format('Y-m-d\TH:i:s\Z'),
            'expires_at' => $exp->format('Y-m-d\TH:i:s\Z'),
        ]);

        return new IdempotencyLookup('reserved');
    }

    public function commitOutcome(string $scopeKey, string $idempotencyKey, int $domainRevision, array $outcome): void
    {
        $table = $this->wpdb->prefix . 'ps_idempotency_ledger';
        $this->wpdb->update(
            $table,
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
