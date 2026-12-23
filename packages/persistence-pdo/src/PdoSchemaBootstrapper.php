<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Pdo;

use PDO;

final class PdoSchemaBootstrapper
{
    public static function migrateAndSeed(PDO $pdo, string $repoRoot): void
    {
        $pdo->exec('PRAGMA foreign_keys = ON;');
        $ddl = [
            "CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, default_currency TEXT NOT NULL DEFAULT 'USD', default_timezone TEXT NOT NULL DEFAULT 'UTC', created_at TEXT NOT NULL);",
            "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, locale TEXT NOT NULL DEFAULT 'en-US', timezone TEXT NOT NULL DEFAULT 'America/New_York', app_mfa_enabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);",
            'CREATE TABLE IF NOT EXISTS memberships (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id, user_id));',
            'CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, country_code TEXT NOT NULL, tax_id TEXT NULL, credit_limit REAL NOT NULL DEFAULT 0, notes TEXT NULL, is_active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id, email));',
            'CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT NOT NULL, name TEXT NOT NULL, unit_price REAL NOT NULL, status TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, UNIQUE(tenant_id, sku));',
            'CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, slug TEXT NOT NULL, label TEXT NOT NULL, UNIQUE(tenant_id, slug));',
            'CREATE TABLE IF NOT EXISTS product_tags (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, product_id TEXT NOT NULL, tag_id TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);',
            'CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, customer_id TEXT NOT NULL, order_number TEXT NOT NULL, status TEXT NOT NULL, order_date TEXT NOT NULL, total_amount REAL NOT NULL DEFAULT 0, rich_notes_ast TEXT NULL, version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id, order_number));',
            'CREATE TABLE IF NOT EXISTS order_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, order_id TEXT NOT NULL, product_id TEXT NOT NULL, quantity INTEGER NOT NULL, unit_price REAL NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);',
            'CREATE TABLE IF NOT EXISTS variants (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, order_item_id TEXT NOT NULL, attribute_key TEXT NOT NULL, attribute_value TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);',
            'CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, resource_type TEXT NULL, resource_id TEXT NULL, state TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE, mime_type TEXT NOT NULL, byte_size INTEGER NOT NULL, sha256 TEXT NOT NULL, fencing_token INTEGER NOT NULL DEFAULT 0, expires_at TEXT NULL, created_at TEXT NOT NULL);',
            'CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NULL, read_at TEXT NULL, created_at TEXT NOT NULL);',
            'CREATE TABLE IF NOT EXISTS ps_idempotency_ledger (scope_key TEXT NOT NULL, idempotency_key TEXT NOT NULL, payload_hash TEXT NOT NULL, status TEXT NOT NULL, domain_revision INTEGER NOT NULL DEFAULT 0, outcome_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (scope_key, idempotency_key));',
            'CREATE TABLE IF NOT EXISTS ps_outbox (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, effect_id TEXT NOT NULL UNIQUE, topic TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);',
            'CREATE TABLE IF NOT EXISTS ps_panel_instances (instance_id TEXT PRIMARY KEY, panel_id TEXT NOT NULL, tenant_id TEXT NULL, principal_id TEXT NOT NULL, session_id TEXT NULL, route_id TEXT NOT NULL, schema_definition_version TEXT NOT NULL, revision INTEGER NOT NULL, state_json TEXT NOT NULL, last_snapshot_json TEXT NOT NULL, expires_at_epoch_ms BIGINT NOT NULL);',
        ];
        foreach ($ddl as $sql) {
            $pdo->exec($sql);
        }
        if ((int) $pdo->query('SELECT COUNT(*) FROM tenants')->fetchColumn() > 0) {
            return;
        }
        $seed = json_decode((string) file_get_contents($repoRoot . '/protocol/conformance/seed.json'), true, 512, JSON_THROW_ON_ERROR);
        foreach (['tenants', 'users', 'memberships', 'customers', 'products', 'tags', 'product_tags', 'orders', 'order_items', 'variants', 'attachments', 'notifications'] as $table) {
            foreach ($seed[$table] ?? [] as $row) {
                $cols = array_keys($row);
                $vals = array_map(static fn (mixed $v): mixed => is_bool($v) ? ($v ? 1 : 0) : $v, array_values($row));
                $stmt = $pdo->prepare('INSERT INTO ' . $table . ' (' . implode(', ', $cols) . ') VALUES (' . implode(', ', array_fill(0, count($cols), '?')) . ')');
                $stmt->execute($vals);
            }
        }
    }
}
