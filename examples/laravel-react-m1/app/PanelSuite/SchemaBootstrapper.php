<?php

declare(strict_types=1);

namespace App\PanelSuite;

use Illuminate\Database\ConnectionInterface;

/**
 * Applies the canonical conformance schema.sql + ps_panel_instances and seeds from seed.json.
 */
final class SchemaBootstrapper
{
    public static function migrateAndSeed(ConnectionInterface $db, string $repoRoot): void
    {
        $sqlPath = $repoRoot . '/protocol/conformance/schema.sql';
        $seedPath = $repoRoot . '/protocol/conformance/seed.json';

        $pdo = $db->getPdo();
        $pdo->exec('PRAGMA foreign_keys = ON;');
        $exists = $pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tenants'")?->fetchColumn();
        if (! $exists) {
            $pdo->exec((string) file_get_contents($sqlPath));
        }
        $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS ps_panel_instances (
    instance_id VARCHAR(255) PRIMARY KEY,
    panel_id VARCHAR(64) NOT NULL,
    tenant_id VARCHAR(64) NULL,
    principal_id VARCHAR(128) NOT NULL,
    session_id VARCHAR(255) NULL,
    route_id VARCHAR(128) NOT NULL,
    schema_definition_version VARCHAR(64) NOT NULL,
    revision INTEGER NOT NULL,
    state_json TEXT NOT NULL,
    last_snapshot_json TEXT NOT NULL,
    expires_at_epoch_ms BIGINT NOT NULL
);
SQL);

        if ($db->table('tenants')->count() > 0) {
            return;
        }

        /** @var array<string, mixed> $seed */
        $seed = json_decode((string) file_get_contents($seedPath), true, 512, JSON_THROW_ON_ERROR);

        foreach (['tenants', 'users', 'memberships', 'customers', 'products', 'tags', 'product_tags', 'orders', 'order_items', 'variants', 'attachments', 'notifications'] as $table) {
            foreach ($seed[$table] ?? [] as $row) {
                $db->table($table)->insert($row);
            }
        }
    }
}
