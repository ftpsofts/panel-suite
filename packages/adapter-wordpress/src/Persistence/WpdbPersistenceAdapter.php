<?php

declare(strict_types=1);

namespace PanelSuite\WordPress\Persistence;

use PanelSuite\Core\Contracts\ConditionalUpdatePort;
use PanelSuite\Core\Contracts\PersistenceCapabilities;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RelationalPersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\SoftDeletePersistencePort;
use PanelSuite\Core\Contracts\TablePage;
use PanelSuite\Core\Contracts\TableQuery;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Contracts\TenantDirectoryPort;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\QueryBuilderValidator;
use Throwable;
use wpdb;

/**
 * WordPress $wpdb / WP_Query persistence adapter (GPL-2.0-or-later).
 * Declares `flat-limited` capabilities explicitly (ADR-0004):
 * - Physical multisite prefix scoping via `$wpdb->prefix` + tenant scoping.
 * - Explicit CAPABILITY_UNSUPPORTED failure on joins, relation_sorting, pivot_operations,
 *   nested_relation_predicates, relation_aggregates, polymorphic_relations, and bulk_reorder.
 */
final class WpdbPersistenceAdapter implements PersistencePort, TenantDirectoryPort, ConditionalUpdatePort, SoftDeletePersistencePort, RelationalPersistencePort
{
    /** @var array<string, string> */
    private readonly array $resourceTableMap;

    /**
     * @param  array<string, string>  $resourceTableMap
     */
    public function __construct(
        private readonly wpdb $wpdb,
        array $resourceTableMap = [
            'customers' => 'ps_customers',
            'orders' => 'ps_orders',
            'products' => 'ps_products',
            'tags' => 'ps_tags',
            'order_items' => 'ps_order_items',
            'attachments' => 'ps_attachments',
            'notifications' => 'ps_notifications',
        ],
    ) {
        $this->resourceTableMap = $resourceTableMap;
    }

    public function capabilities(): PersistenceCapabilities
    {
        return new PersistenceCapabilities(
            adapterId: 'panel-suite/adapter-wordpress',
            adapterVersion: '0.1.0',
            tier: 'flat-limited',
            operations: [
                'joins' => false,
                'nested_relation_predicates' => false,
                'relation_sorting' => false,
                'aggregates_and_counts' => true,
                'relation_aggregates' => false,
                'polymorphic_relations' => false,
                'pivot_operations' => false,
                'pivot_duplicate_keys' => false,
                'soft_deletes' => true,
                'offset_pagination' => true,
                'cursor_pagination' => false,
                'bulk_reorder' => false,
                'case_insensitive_search' => true,
            ],
            transactions: [
                'acid_transactions' => true,
                'savepoints' => false,
                'pessimistic_row_locking' => false,
                'optimistic_version_check' => true,
                'transactional_outbox_with_domain' => false,
            ],
            nullSortOrder: 'driver_default',
            collationSensitivity: 'case_insensitive',
            nativeEscapeHatchSupported: false,
        );
    }

    public function migrateAndSeedBlogTables(string $repoRoot, ?string $blogTenantId = null): void
    {
        $p = $this->wpdb->prefix;
        $ddl = [
            "CREATE TABLE IF NOT EXISTS {$p}ps_customers (id VARCHAR(64) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, name VARCHAR(255) NOT NULL, email VARCHAR(255) NOT NULL, country_code VARCHAR(8) NOT NULL, tax_id VARCHAR(64) NULL, credit_limit REAL NOT NULL DEFAULT 0, notes TEXT NULL, is_active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, deleted_at VARCHAR(64) NULL, created_at VARCHAR(64) NOT NULL)",
            "CREATE TABLE IF NOT EXISTS {$p}ps_products (id VARCHAR(64) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, sku VARCHAR(64) NOT NULL, name VARCHAR(255) NOT NULL, unit_price REAL NOT NULL, status VARCHAR(32) NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at VARCHAR(64) NOT NULL)",
            "CREATE TABLE IF NOT EXISTS {$p}ps_tags (id VARCHAR(64) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, slug VARCHAR(64) NOT NULL, label VARCHAR(128) NOT NULL)",
            "CREATE TABLE IF NOT EXISTS {$p}ps_orders (id VARCHAR(64) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, customer_id VARCHAR(64) NOT NULL, order_number VARCHAR(64) NOT NULL, status VARCHAR(32) NOT NULL, order_date VARCHAR(32) NOT NULL, total_amount REAL NOT NULL DEFAULT 0, rich_notes_ast TEXT NULL, version INTEGER NOT NULL DEFAULT 1, deleted_at VARCHAR(64) NULL, created_at VARCHAR(64) NOT NULL)",
            "CREATE TABLE IF NOT EXISTS {$p}ps_order_items (id VARCHAR(64) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, order_id VARCHAR(64) NOT NULL, product_id VARCHAR(64) NOT NULL, quantity INTEGER NOT NULL, unit_price REAL NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0)",
            "CREATE TABLE IF NOT EXISTS {$p}ps_attachments (id VARCHAR(64) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, owner_user_id VARCHAR(64) NOT NULL, resource_type VARCHAR(64) NULL, resource_id VARCHAR(64) NULL, state VARCHAR(32) NOT NULL, object_key VARCHAR(255) NOT NULL, mime_type VARCHAR(128) NOT NULL, byte_size INTEGER NOT NULL, sha256 VARCHAR(128) NOT NULL, fencing_token INTEGER NOT NULL DEFAULT 0, expires_at VARCHAR(64) NULL, created_at VARCHAR(64) NOT NULL)",
            "CREATE TABLE IF NOT EXISTS {$p}ps_notifications (id VARCHAR(64) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, user_id VARCHAR(64) NOT NULL, title VARCHAR(255) NOT NULL, body TEXT NULL, read_at VARCHAR(64) NULL, created_at VARCHAR(64) NOT NULL)",
            "CREATE TABLE IF NOT EXISTS {$p}ps_panel_instances (instance_id VARCHAR(128) PRIMARY KEY, panel_id VARCHAR(64) NOT NULL, tenant_id VARCHAR(64) NULL, principal_id VARCHAR(64) NOT NULL, session_id VARCHAR(128) NULL, route_id VARCHAR(128) NOT NULL, schema_definition_version VARCHAR(32) NOT NULL, revision INTEGER NOT NULL, state_json TEXT NOT NULL, last_snapshot_json TEXT NOT NULL, expires_at_epoch_ms INTEGER NOT NULL)",
            "CREATE TABLE IF NOT EXISTS {$p}ps_idempotency_ledger (scope_key VARCHAR(255) NOT NULL, idempotency_key VARCHAR(255) NOT NULL, payload_hash VARCHAR(128) NOT NULL, status VARCHAR(32) NOT NULL, domain_revision INTEGER NOT NULL DEFAULT 0, outcome_json TEXT NOT NULL, created_at VARCHAR(64) NOT NULL, expires_at VARCHAR(64) NOT NULL, PRIMARY KEY (scope_key, idempotency_key))",
        ];
        foreach ($ddl as $sql) {
            $this->wpdb->query($sql);
        }

        $cnt = (int) $this->wpdb->get_var("SELECT COUNT(*) FROM {$p}ps_customers");
        if ($cnt > 0) {
            return;
        }

        $seed = json_decode((string) file_get_contents($repoRoot . '/protocol/conformance/seed.json'), true, 512, JSON_THROW_ON_ERROR);
        $targetTenant = $blogTenantId ?? 't-acme';
        foreach (['customers', 'products', 'tags', 'orders', 'order_items', 'attachments', 'notifications'] as $res) {
            $table = $p . 'ps_' . $res;
            foreach ($seed[$res] ?? [] as $row) {
                if (($row['tenant_id'] ?? $targetTenant) !== $targetTenant) {
                    continue;
                }
                $clean = [];
                foreach ($row as $k => $v) {
                    $clean[$k] = is_bool($v) ? ($v ? 1 : 0) : $v;
                }
                $this->wpdb->insert($table, $clean);
            }
        }
    }

    public function queryRecords(RequestContext $ctx, string $resource, TableQuery $query): TablePage
    {
        if ($query->joinRelation !== null) {
            throw new ProtocolException(
                ErrorCode::CAPABILITY_UNSUPPORTED,
                'WordPress flat-limited persistence adapter does not support joinRelation queries (persistence.operations.joins = false).',
            );
        }
        if (str_contains($query->sort, '.')) {
            throw new ProtocolException(
                ErrorCode::CAPABILITY_UNSUPPORTED,
                "WordPress flat-limited persistence adapter does not support relation sort '{$query->sort}' (persistence.operations.relation_sorting = false).",
            );
        }

        $table = $this->prefixedTable($resource);
        [$whereSql, $params] = $this->buildWhereParts($ctx, $resource, $query);

        $countSql = "SELECT COUNT(*) FROM {$table} {$whereSql}";
        $preparedCount = $params !== [] ? $this->wpdb->prepare($countSql, $params) : $countSql;
        $total = (int) $this->wpdb->get_var((string) $preparedCount);

        $sortCol = in_array($query->sort, $query->sortableColumns, true) ? self::safeIdent($query->sort) : 'id';
        $dir = strtolower($query->direction) === 'desc' ? 'DESC' : 'ASC';
        $limit = max(1, min(100, $query->perPage));
        $offset = (max(1, $query->page) - 1) * $limit;

        $dataSql = "SELECT * FROM {$table} {$whereSql} ORDER BY {$sortCol} {$dir} LIMIT %d OFFSET %d";
        $dataParams = array_merge($params, [$limit, $offset]);
        $preparedData = $this->wpdb->prepare($dataSql, $dataParams);
        $rows = $this->wpdb->get_results((string) $preparedData, ARRAY_A);
        $rows = is_array($rows) ? array_map($this->normalizeRow(...), $rows) : [];

        return new TablePage($rows, $total, max(1, $query->page), $limit);
    }

    /**
     * Native WordPress WP_Query lookup for custom-post-type backed resources when queried by post_type.
     *
     * @return list<array<string, mixed>>
     */
    public function queryWordPressPosts(string $postType = 'ps_customer', string $search = '', int $limit = 15): array
    {
        if (! class_exists(\WP_Query::class)) {
            return [];
        }
        $wpq = new \WP_Query([
            'post_type' => $postType,
            'post_status' => 'publish',
            's' => $search,
            'posts_per_page' => max(1, min(100, $limit)),
            'orderby' => 'title',
            'order' => 'ASC',
            'no_found_rows' => true,
        ]);
        $out = [];
        foreach ($wpq->posts as $post) {
            if ($post instanceof \WP_Post) {
                $out[] = [
                    'id' => (string) $post->ID,
                    'title' => (string) $post->post_title,
                    'slug' => (string) $post->post_name,
                    'blog_id' => function_exists('get_current_blog_id') ? (int) get_current_blog_id() : 1,
                ];
            }
        }

        return $out;
    }

    public function findScopedRecord(RequestContext $ctx, string $resource, string $id): ?array
    {
        return $this->findByScope($ctx, $resource, $id, false);
    }

    public function findScopedRecordIncludingTrashed(RequestContext $ctx, string $resource, string $id): ?array
    {
        return $this->findByScope($ctx, $resource, $id, true);
    }

    /**
     * @return array<string, mixed>|null
     */
    private function findByScope(RequestContext $ctx, string $resource, string $id, bool $withTrashed): ?array
    {
        $table = $this->prefixedTable($resource);
        $tenantId = $ctx->tenantId();
        $clauses = ['id = %s'];
        $params = [$id];
        if ($tenantId !== null && $resource !== 'tenants') {
            $clauses[] = 'tenant_id = %s';
            $params[] = $tenantId;
        }
        if (! $withTrashed && in_array($resource, ['customers', 'orders'], true)) {
            $clauses[] = 'deleted_at IS NULL';
        }
        $sql = "SELECT * FROM {$table} WHERE " . implode(' AND ', $clauses) . ' LIMIT 1';
        $row = $this->wpdb->get_row((string) $this->wpdb->prepare($sql, $params), ARRAY_A);

        return is_array($row) ? $this->normalizeRow($row) : null;
    }

    public function createRecord(RequestContext $ctx, string $resource, array $data): array
    {
        $table = $this->prefixedTable($resource);
        $payload = $data;
        if ($ctx->tenantId() !== null && ! isset($payload['tenant_id']) && $resource !== 'tenants') {
            $payload['tenant_id'] = $ctx->tenantId();
        }
        if (! isset($payload['id'])) {
            $payload['id'] = substr($resource, 0, 4) . '-wp-' . bin2hex(random_bytes(5));
        }
        if (! isset($payload['created_at']) && in_array($resource, ['customers', 'orders', 'products', 'attachments', 'notifications'], true)) {
            $payload['created_at'] = $ctx->clock->nowUtc()->format('Y-m-d\TH:i:s\Z');
        }
        if (! isset($payload['version']) && in_array($resource, ['customers', 'orders', 'products'], true)) {
            $payload['version'] = 1;
        }

        $clean = [];
        foreach ($payload as $k => $v) {
            if (is_array($v)) {
                $clean[$k] = json_encode($v, JSON_THROW_ON_ERROR);
            } elseif (is_bool($v)) {
                $clean[$k] = $v ? 1 : 0;
            } else {
                $clean[$k] = $v;
            }
        }
        $ok = $this->wpdb->insert($table, $clean);
        if ($ok === false) {
            throw new ProtocolException(ErrorCode::INTERNAL_ERROR, 'WordPress $wpdb insert failed: ' . $this->wpdb->last_error);
        }

        return $this->findByScope($ctx, $resource, (string) $payload['id'], true) ?? $payload;
    }

    public function updateRecordOptimistic(RequestContext $ctx, string $resource, string $id, int $expectedVersion, array $data): ?array
    {
        $table = $this->prefixedTable($resource);
        $nextData = $data;
        $nextData['version'] = $expectedVersion + 1;
        $clean = [];
        foreach ($nextData as $k => $v) {
            $clean[$k] = is_array($v) ? json_encode($v, JSON_THROW_ON_ERROR) : (is_bool($v) ? ($v ? 1 : 0) : $v);
        }
        $where = ['id' => $id, 'version' => $expectedVersion];
        if ($ctx->tenantId() !== null && $resource !== 'tenants') {
            $where['tenant_id'] = $ctx->tenantId();
        }
        $affected = $this->wpdb->update($table, $clean, $where);
        if ((int) $affected !== 1) {
            return null;
        }

        return $this->findByScope($ctx, $resource, $id, true);
    }

    public function updateRecordConditional(RequestContext $ctx, string $resource, string $id, array $expectedEquals, array $data): ?array
    {
        $table = $this->prefixedTable($resource);
        $where = ['id' => $id];
        if ($ctx->tenantId() !== null && $resource !== 'tenants') {
            $where['tenant_id'] = $ctx->tenantId();
        }
        foreach ($expectedEquals as $k => $v) {
            $where[self::safeIdent((string) $k)] = $v;
        }
        $clean = [];
        foreach ($data as $k => $v) {
            $clean[$k] = is_array($v) ? json_encode($v, JSON_THROW_ON_ERROR) : (is_bool($v) ? ($v ? 1 : 0) : $v);
        }
        $affected = $this->wpdb->update($table, $clean, $where);
        if ((int) $affected !== 1) {
            return null;
        }

        return $this->findByScope($ctx, $resource, $id, true);
    }

    public function existsScoped(RequestContext $ctx, string $resource, string $id): bool
    {
        return $this->findByScope($ctx, $resource, $id, true) !== null;
    }

    public function replicateRecord(RequestContext $ctx, string $resource, string $id, array $overrides = []): ?array
    {
        $existing = $this->findByScope($ctx, $resource, $id, false);
        if ($existing === null) {
            return null;
        }
        unset($existing['id'], $existing['created_at'], $existing['deleted_at'], $existing['version']);
        foreach ($overrides as $k => $v) {
            $existing[$k] = $v;
        }

        return $this->createRecord($ctx, $resource, $existing);
    }

    public function deleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $table = $this->prefixedTable($resource);
        $where = ['id' => $id];
        if ($ctx->tenantId() !== null) {
            $where['tenant_id'] = $ctx->tenantId();
        }

        return (int) $this->wpdb->delete($table, $where) > 0;
    }

    public function softDeleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $table = $this->prefixedTable($resource);
        $where = ['id' => $id];
        if ($ctx->tenantId() !== null) {
            $where['tenant_id'] = $ctx->tenantId();
        }

        return (int) $this->wpdb->update($table, ['deleted_at' => $ctx->clock->nowUtc()->format('Y-m-d\TH:i:s\Z')], $where) > 0;
    }

    public function restoreRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $table = $this->prefixedTable($resource);
        $where = ['id' => $id];
        if ($ctx->tenantId() !== null) {
            $where['tenant_id'] = $ctx->tenantId();
        }

        return (int) $this->wpdb->update($table, ['deleted_at' => null], $where) > 0;
    }

    public function forceDeleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        return $this->deleteRecord($ctx, $resource, $id);
    }

    public function transaction(callable $fn): mixed
    {
        $this->wpdb->query('BEGIN');
        try {
            $res = $fn();
            $this->wpdb->query('COMMIT');

            return $res;
        } catch (Throwable $e) {
            $this->wpdb->query('ROLLBACK');
            throw $e;
        }
    }

    public function healthCheck(): bool
    {
        try {
            return (int) $this->wpdb->get_var('SELECT 1') === 1;
        } catch (Throwable) {
            return false;
        }
    }

    public function findTenantBySlug(string $slug): ?TenantContext
    {
        return $this->resolveTenant($slug);
    }

    public function findTenantById(string $id): ?TenantContext
    {
        return $this->resolveTenant($id);
    }

    private function resolveTenant(string $slugOrId): ?TenantContext
    {
        $blogId = function_exists('get_current_blog_id') ? (int) get_current_blog_id() : 1;
        if ($slugOrId === 'acme-north' || $slugOrId === 't-acme' || $slugOrId === 'blog-1') {
            return new TenantContext('t-acme', 'acme-north', 'Acme Corp', 'USD', 'UTC');
        }
        if ($slugOrId === 'beta-south' || $slugOrId === 't-beta' || $slugOrId === 'blog-2') {
            return new TenantContext('t-beta', 'beta-south', 'Beta South', 'USD', 'UTC');
        }

        return new TenantContext("blog-{$blogId}", "blog-{$blogId}", "WP Site {$blogId}", 'USD', 'UTC');
    }

    public function listAllRecords(RequestContext $ctx, string $resource): array
    {
        $table = $this->prefixedTable($resource);
        $tenantId = $ctx->tenantId();
        if ($tenantId !== null) {
            $rows = $this->wpdb->get_results((string) $this->wpdb->prepare("SELECT * FROM {$table} WHERE tenant_id = %s", [$tenantId]), ARRAY_A);
        } else {
            $rows = $this->wpdb->get_results("SELECT * FROM {$table}", ARRAY_A);
        }

        return is_array($rows) ? array_map($this->normalizeRow(...), $rows) : [];
    }

    public function queryAttachedPivot(RequestContext $ctx, string $pivotTable, string $parentColumn, string $parentId, string $relatedKeyColumn, string $relatedResource): array
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'WordPress flat-limited persistence adapter disables ORM pivot operations (persistence.operations.pivot_operations = false).');
    }

    public function queryUnattachedPivot(RequestContext $ctx, string $pivotTable, string $parentColumn, string $parentId, string $relatedKeyColumn, string $relatedResource, string $search = ''): array
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'WordPress flat-limited persistence adapter disables ORM pivot operations (persistence.operations.pivot_operations = false).');
    }

    public function attachPivot(RequestContext $ctx, string $pivotTable, string $parentColumn, string $parentId, string $relatedKeyColumn, string $relatedId, array $pivotData = []): bool
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'WordPress flat-limited persistence adapter disables ORM pivot operations (persistence.operations.pivot_operations = false).');
    }

    public function detachPivot(RequestContext $ctx, string $pivotTable, string $parentColumn, string $parentId, string $relatedKeyColumn, string $relatedId): bool
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'WordPress flat-limited persistence adapter disables ORM pivot operations (persistence.operations.pivot_operations = false).');
    }

    public function associateRecord(RequestContext $ctx, string $resource, string $id, string $foreignKey, ?string $parentId): bool
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'WordPress flat-limited persistence adapter disables associateRecord.');
    }

    public function reorderRecords(RequestContext $ctx, string $resource, array $orderedIds, string $sortColumn = 'sort_order'): void
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'WordPress flat-limited persistence adapter disables bulk_reorder (persistence.operations.bulk_reorder = false).');
    }

    public function summarizeRecords(RequestContext $ctx, string $resource, TableQuery $query, array $summarizers): array
    {
        $table = $this->prefixedTable($resource);
        [$whereSql, $params] = $this->buildWhereParts($ctx, $resource, $query);
        $out = [];
        foreach ($summarizers as $sum) {
            $col = self::safeIdent((string) $sum['column']);
            $t = strtolower((string) $sum['type']);
            $fn = match ($t) {
                'sum' => "COALESCE(SUM({$col}), 0)",
                'avg' => "COALESCE(AVG({$col}), 0)",
                'min' => "MIN({$col})",
                'max' => "MAX({$col})",
                default => 'COUNT(*)',
            };
            $sql = "SELECT {$fn} FROM {$table} {$whereSql}";
            $prepared = $params !== [] ? $this->wpdb->prepare($sql, $params) : $sql;
            $val = $this->wpdb->get_var((string) $prepared);
            $out["{$col}.{$t}"] = is_numeric($val) ? (float) $val : $val;
        }

        return $out;
    }

    /**
     * @return array{0: string, 1: list<mixed>}
     */
    private function buildWhereParts(RequestContext $ctx, string $resource, TableQuery $query): array
    {
        $clauses = [];
        $params = [];

        if ($ctx->tenantId() !== null) {
            $clauses[] = 'tenant_id = %s';
            $params[] = $ctx->tenantId();
        }
        if (in_array($resource, ['customers', 'orders'], true)) {
            if ($query->trashed === 'without') {
                $clauses[] = 'deleted_at IS NULL';
            } elseif ($query->trashed === 'only') {
                $clauses[] = 'deleted_at IS NOT NULL';
            }
        }
        foreach ($query->extraWhereEquals as $col => $val) {
            $clauses[] = self::safeIdent((string) $col) . ' = %s';
            $params[] = (string) $val;
        }
        if ($query->search !== '' && $query->searchableColumns !== []) {
            $likeParts = [];
            foreach ($query->searchableColumns as $col) {
                $likeParts[] = 'LOWER(' . self::safeIdent($col) . ') LIKE %s';
                $params[] = '%' . strtolower($query->search) . '%';
            }
            $clauses[] = '(' . implode(' OR ', $likeParts) . ')';
        }
        if ($query->queryBuilderAst !== null) {
            QueryBuilderValidator::assertValid($query->queryBuilderAst, $query->allowedConstraints, $this->capabilities());
            $this->compileAst($query->queryBuilderAst, $clauses, $params);
        }

        return [$clauses !== [] ? ('WHERE ' . implode(' AND ', $clauses)) : '', $params];
    }

    /**
     * @param  array<string, mixed>  $node
     * @param  list<string>  $clauses
     * @param  list<mixed>  $params
     */
    private function compileAst(array $node, array &$clauses, array &$params): void
    {
        if (isset($node['rules']) && is_array($node['rules'])) {
            $comb = strtoupper((string) ($node['combinator'] ?? 'AND'));
            $sub = [];
            foreach ($node['rules'] as $child) {
                if (is_array($child)) {
                    $this->compileAst($child, $sub, $params);
                }
            }
            if ($sub !== []) {
                $clauses[] = '(' . implode(" {$comb} ", $sub) . ')';
            }

            return;
        }
        $c = self::safeIdent((string) ($node['constraint'] ?? ''));
        $op = (string) ($node['operator'] ?? '');
        $val = $node['value'] ?? null;
        if (in_array($op, ['has', 'relation_count_gte'], true)) {
            throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'WordPress flat-limited persistence does not support relation predicates.');
        }
        switch ($op) {
            case 'equals':
                $clauses[] = "{$c} = %s";
                $params[] = $val;
                break;
            case 'not_equals':
                $clauses[] = "{$c} != %s";
                $params[] = $val;
                break;
            case 'contains':
                $clauses[] = "LOWER({$c}) LIKE %s";
                $params[] = '%' . strtolower((string) $val) . '%';
                break;
            case 'gt':
                $clauses[] = "{$c} > %s";
                $params[] = $val;
                break;
            case 'gte':
                $clauses[] = "{$c} >= %s";
                $params[] = $val;
                break;
            case 'lt':
                $clauses[] = "{$c} < %s";
                $params[] = $val;
                break;
            case 'lte':
                $clauses[] = "{$c} <= %s";
                $params[] = $val;
                break;
            case 'is_true':
                $clauses[] = "{$c} = 1";
                break;
            case 'is_false':
                $clauses[] = "{$c} = 0";
                break;
            default:
                throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsupported QueryBuilder operator '{$op}'.");
        }
    }

    private function prefixedTable(string $resource): string
    {
        if (! isset($this->resourceTableMap[$resource])) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown WordPress resource: {$resource}");
        }

        return $this->wpdb->prefix . self::safeIdent($this->resourceTableMap[$resource]);
    }

    private static function safeIdent(string $ident): string
    {
        if (preg_match('/^[a-zA-Z0-9_]+$/', $ident) !== 1) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsafe identifier: {$ident}");
        }

        return $ident;
    }

    /**
     * @param  array<string, mixed>  $row
     * @return array<string, mixed>
     */
    private function normalizeRow(array $row): array
    {
        if (isset($row['credit_limit'])) {
            $row['credit_limit'] = (float) $row['credit_limit'];
        }
        if (isset($row['unit_price'])) {
            $row['unit_price'] = (float) $row['unit_price'];
        }
        if (isset($row['total_amount'])) {
            $row['total_amount'] = (float) $row['total_amount'];
        }
        if (isset($row['version'])) {
            $row['version'] = (int) $row['version'];
        }
        if (isset($row['is_active'])) {
            $row['is_active'] = (bool) (int) $row['is_active'];
        }

        return $row;
    }
}
