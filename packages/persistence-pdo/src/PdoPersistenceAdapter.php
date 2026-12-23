<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Pdo;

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
use PDO;
use Throwable;

/**
 * Pure PDO persistence adapter declaring explicit `relational-limited` capabilities (ADR-0004).
 * Supports single-hop joins, aggregates, soft deletes, offset pagination, and ACID transactions;
 * explicitly rejects unsupported ORM capabilities (`pivot_operations`, `pivot_duplicate_keys`,
 * `nested_relation_predicates`, `relation_aggregates`, `bulk_reorder`, `polymorphic_relations`).
 */
final class PdoPersistenceAdapter implements PersistencePort, TenantDirectoryPort, ConditionalUpdatePort, SoftDeletePersistencePort, RelationalPersistencePort
{
    private int $txDepth = 0;

    /**
     * @param  array<string, string>  $resourceTableMap
     */
    public function __construct(
        private readonly PDO $pdo,
        private readonly array $resourceTableMap = [
            'customers' => 'customers',
            'orders' => 'orders',
            'products' => 'products',
            'tags' => 'tags',
            'product_tags' => 'product_tags',
            'order_items' => 'order_items',
            'variants' => 'variants',
            'attachments' => 'attachments',
            'notifications' => 'notifications',
        ],
    ) {
        $this->pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $this->pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    }

    public function capabilities(): PersistenceCapabilities
    {
        return new PersistenceCapabilities(
            adapterId: 'panel-suite/persistence-pdo',
            adapterVersion: '0.1.0',
            tier: 'relational-limited',
            operations: [
                'joins' => true,
                'nested_relation_predicates' => false,
                'relation_sorting' => true,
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
                'savepoints' => true,
                'pessimistic_row_locking' => false,
                'optimistic_version_check' => true,
                'transactional_outbox_with_domain' => true,
            ],
            nullSortOrder: 'driver_default',
            collationSensitivity: 'case_insensitive',
            nativeEscapeHatchSupported: false,
        );
    }

    public function queryRecords(RequestContext $ctx, string $resource, TableQuery $query): TablePage
    {
        $table = $this->tableFor($resource);
        [$selectSql, $fromJoinSql, $whereSql, $params] = $this->buildWhereParts($ctx, $resource, $table, $query);

        $cntStmt = $this->pdo->prepare("SELECT COUNT(*) {$fromJoinSql} {$whereSql}");
        $cntStmt->execute($params);
        $total = (int) $cntStmt->fetchColumn();

        $sortMap = is_array($query->joinRelation['sort_map'] ?? null) ? $query->joinRelation['sort_map'] : [];
        $sortCol = in_array($query->sort, $query->sortableColumns, true) ? $query->sort : 'id';
        $sqlSortCol = self::safeIdent((string) ($sortMap[$sortCol] ?? ($table . '.' . $sortCol)));
        $dir = strtolower($query->direction) === 'desc' ? 'DESC' : 'ASC';
        $orderSql = $sortCol === 'id' ? "ORDER BY {$sqlSortCol} {$dir}" : "ORDER BY {$sqlSortCol} {$dir}, {$table}.id ASC";

        $offset = max(0, ($query->page - 1) * $query->perPage);
        $stmt = $this->pdo->prepare("SELECT {$selectSql} {$fromJoinSql} {$whereSql} {$orderSql} LIMIT ? OFFSET ?");
        $stmt->execute([...$params, $query->perPage, $offset]);
        $rows = $stmt->fetchAll() ?: [];

        return new TablePage($rows, $total, $query->page, $query->perPage);
    }

    /**
     * @return array{0: string, 1: string, 2: string, 3: list<mixed>}
     */
    private function buildWhereParts(RequestContext $ctx, string $resource, string $table, TableQuery $query): array
    {
        $selects = ["{$table}.*"];
        $fromJoin = "FROM {$table}";
        $clauses = [];
        $params = [];

        if ($query->joinRelation !== null) {
            $relTable = self::safeIdent((string) ($query->joinRelation['table'] ?? ''));
            $localKey = self::safeIdent((string) ($query->joinRelation['local_key'] ?? ''));
            $foreignKey = self::safeIdent((string) ($query->joinRelation['foreign_key'] ?? 'id'));
            if ($relTable !== '' && $localKey !== '') {
                if ($ctx->tenantId() !== null) {
                    $fromJoin .= " LEFT JOIN {$relTable} ON {$table}.{$localKey} = {$relTable}.{$foreignKey} AND {$relTable}.tenant_id = ?";
                    $params[] = $ctx->tenantId();
                } else {
                    $fromJoin .= " LEFT JOIN {$relTable} ON {$table}.{$localKey} = {$relTable}.{$foreignKey}";
                }
                foreach (($query->joinRelation['columns'] ?? []) as $rc => $alias) {
                    $selects[] = $relTable . '.' . self::safeIdent((string) $rc) . ' AS ' . self::safeIdent((string) $alias);
                }
            }
        }

        if ($ctx->tenantId() !== null) {
            $clauses[] = "{$table}.tenant_id = ?";
            $params[] = $ctx->tenantId();
        }
        if ($this->hasDeletedAt($resource)) {
            if ($query->trashed === 'only') {
                $clauses[] = "{$table}.deleted_at IS NOT NULL";
            } elseif ($query->trashed !== 'with') {
                $clauses[] = "{$table}.deleted_at IS NULL";
            }
        }
        foreach ($query->extraWhereEquals as $col => $val) {
            $clauses[] = $table . '.' . self::safeIdent((string) $col) . ' = ?';
            $params[] = $val;
        }
        foreach ($query->filters as $col => $val) {
            $sc = $table . '.' . self::safeIdent((string) $col);
            if (is_array($val) && $val !== []) {
                $clauses[] = $sc . ' IN (' . implode(', ', array_fill(0, count($val), '?')) . ')';
                foreach ($val as $item) {
                    $params[] = $item;
                }
            } elseif ($val !== null && $val !== '') {
                $clauses[] = "{$sc} = ?";
                $params[] = $val;
            }
        }

        if ($query->search !== '' && $query->searchableColumns !== []) {
            $pat = '%' . strtolower(self::escapeLike($query->search)) . '%';
            $orParts = [];
            foreach ($query->searchableColumns as $col) {
                $qual = str_contains($col, '.') ? self::safeIdent($col) : ($table . '.' . self::safeIdent($col));
                $orParts[] = "LOWER({$qual}) LIKE ? ESCAPE '\\'";
                $params[] = $pat;
            }
            $clauses[] = '(' . implode(' OR ', $orParts) . ')';
        }

        if ($query->queryBuilderAst !== null) {
            QueryBuilderValidator::assertValid(
                $query->queryBuilderAst,
                $query->allowedConstraints !== [] ? $query->allowedConstraints : $query->sortableColumns,
                $this->capabilities(),
            );
            [$qbSql, $qbParams] = $this->compileQb($table, $query->queryBuilderAst);
            if ($qbSql !== '') {
                $clauses[] = $qbSql;
                array_push($params, ...$qbParams);
            }
        }

        return [implode(', ', $selects), $fromJoin, $clauses !== [] ? ('WHERE ' . implode(' AND ', $clauses)) : '', $params];
    }

    /**
     * @param  array<string, mixed>  $node
     * @return array{0: string, 1: list<mixed>}
     */
    private function compileQb(string $table, array $node): array
    {
        if (isset($node['rules']) && is_array($node['rules'])) {
            $comb = strtolower((string) ($node['combinator'] ?? 'and')) === 'or' ? ' OR ' : ' AND ';
            $parts = [];
            $params = [];
            foreach ($node['rules'] as $ch) {
                if (is_array($ch)) {
                    [$s, $p] = $this->compileQb($table, $ch);
                    if ($s !== '') {
                        $parts[] = $s;
                        array_push($params, ...$p);
                    }
                }
            }

            return [$parts !== [] ? ('(' . implode($comb, $parts) . ')') : '', $params];
        }

        $constraint = (string) ($node['constraint'] ?? '');
        if (str_contains($constraint, '.') && ! $this->capabilities()->supports('persistence.operations.nested_relation_predicates')) {
            throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, "PDO persistence does not support nested relation predicate '{$constraint}'.");
        }
        $op = (string) ($node['operator'] ?? 'equals');
        $val = $node['value'] ?? null;
        $col = $table . '.' . self::safeIdent($constraint);

        return match ($op) {
            'equals' => ["{$col} = ?", [self::normCol($constraint, $val)]],
            'not_equals' => ["{$col} != ?", [self::normCol($constraint, $val)]],
            'gt', 'after' => ["{$col} > ?", [self::normCol($constraint, $val)]],
            'gte' => ["{$col} >= ?", [self::normCol($constraint, $val)]],
            'lt', 'before' => ["{$col} < ?", [self::normCol($constraint, $val)]],
            'lte' => ["{$col} <= ?", [self::normCol($constraint, $val)]],
            'is_true' => ["{$col} = 1", []],
            'is_false' => ["{$col} = 0", []],
            'in' => ["{$col} IN (" . implode(', ', array_fill(0, count(is_array($val) ? $val : [$val]), '?')) . ')', is_array($val) ? array_values($val) : [$val]],
            'contains' => ["LOWER({$col}) LIKE ? ESCAPE '\\'", ['%' . strtolower(self::escapeLike((string) $val)) . '%']],
            'starts_with' => ["LOWER({$col}) LIKE ? ESCAPE '\\'", [strtolower(self::escapeLike((string) $val)) . '%']],
            'ends_with' => ["LOWER({$col}) LIKE ? ESCAPE '\\'", ['%' . strtolower(self::escapeLike((string) $val))]],
            default => throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsupported operator: {$op}"),
        };
    }

    public function findScopedRecord(RequestContext $ctx, string $resource, string $id): ?array
    {
        $table = $this->tableFor($resource);
        $sql = "SELECT * FROM {$table} WHERE id = ?";
        $params = [$id];
        if ($ctx->tenantId() !== null) {
            $sql .= ' AND tenant_id = ?';
            $params[] = $ctx->tenantId();
        }
        if ($this->hasDeletedAt($resource)) {
            $sql .= ' AND deleted_at IS NULL';
        }
        $stmt = $this->pdo->prepare($sql . ' LIMIT 1');
        $stmt->execute($params);
        $row = $stmt->fetch();

        return $row === false ? null : $row;
    }

    public function createRecord(RequestContext $ctx, string $resource, array $data): array
    {
        $table = $this->tableFor($resource);
        $id = $data['id'] ?? (substr($resource, 0, 1) . '-' . bin2hex(random_bytes(8)));
        $now = $ctx->clock->nowUtc()->format('Y-m-d\TH:i:s\Z');
        $payload = array_merge($data, ['id' => $id, 'tenant_id' => $ctx->tenantId()]);
        if (in_array($resource, ['customers', 'orders', 'products'], true)) {
            $payload['version'] = 1;
        }
        if (in_array($resource, ['customers', 'orders', 'products', 'attachments', 'notifications'], true)) {
            $payload['created_at'] = $now;
        }

        $cols = [];
        $vals = [];
        foreach ($payload as $k => $v) {
            $sk = self::safeIdent((string) $k);
            $cols[] = $sk;
            $vals[] = self::normCol($sk, $v);
        }
        $stmt = $this->pdo->prepare('INSERT INTO ' . $table . ' (' . implode(', ', $cols) . ') VALUES (' . implode(', ', array_fill(0, count($cols), '?')) . ')');
        $stmt->execute($vals);

        return $this->findScopedRecord($ctx, $resource, (string) $id) ?? $payload;
    }

    public function updateRecordOptimistic(RequestContext $ctx, string $resource, string $id, int $expectedVersion, array $data): ?array
    {
        $table = $this->tableFor($resource);
        unset($data['id'], $data['tenant_id'], $data['version'], $data['created_at']);
        $data['version'] = $expectedVersion + 1;
        $sets = [];
        $params = [];
        foreach ($data as $k => $v) {
            $sk = self::safeIdent((string) $k);
            $sets[] = "{$sk} = ?";
            $params[] = self::normCol($sk, $v);
        }
        $wheres = ['id = ?', 'version = ?'];
        $params[] = $id;
        $params[] = $expectedVersion;
        if ($ctx->tenantId() !== null) {
            $wheres[] = 'tenant_id = ?';
            $params[] = $ctx->tenantId();
        }
        $stmt = $this->pdo->prepare('UPDATE ' . $table . ' SET ' . implode(', ', $sets) . ' WHERE ' . implode(' AND ', $wheres));
        $stmt->execute($params);
        if ($stmt->rowCount() === 0) {
            return null;
        }

        return $this->findScopedRecord($ctx, $resource, $id);
    }

    public function deleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $table = $this->tableFor($resource);
        $sql = "DELETE FROM {$table} WHERE id = ?";
        $params = [$id];
        if ($ctx->tenantId() !== null) {
            $sql .= ' AND tenant_id = ?';
            $params[] = $ctx->tenantId();
        }
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);

        return $stmt->rowCount() > 0;
    }

    public function existsScoped(RequestContext $ctx, string $resource, string $id): bool
    {
        return $this->findScopedRecord($ctx, $resource, $id) !== null;
    }

    public function transaction(callable $fn): mixed
    {
        $nested = $this->txDepth > 0;
        $sp = 'sp_' . ($this->txDepth + 1);
        $this->txDepth++;
        try {
            if ($nested) {
                $this->pdo->exec("SAVEPOINT {$sp}");
            } else {
                $this->pdo->beginTransaction();
            }
            $out = $fn();
            if ($nested) {
                $this->pdo->exec("RELEASE SAVEPOINT {$sp}");
            } else {
                $this->pdo->commit();
            }

            return $out;
        } catch (Throwable $e) {
            if ($nested) {
                $this->pdo->exec("ROLLBACK TO SAVEPOINT {$sp}");
            } elseif ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        } finally {
            $this->txDepth--;
        }
    }

    public function healthCheck(): bool
    {
        try {
            return $this->pdo->query('SELECT 1') !== false;
        } catch (Throwable) {
            return false;
        }
    }

    public function findTenantBySlug(string $slug): ?TenantContext
    {
        $stmt = $this->pdo->prepare('SELECT * FROM tenants WHERE slug = ? LIMIT 1');
        $stmt->execute([$slug]);
        $r = $stmt->fetch();

        return $r === false ? null : new TenantContext((string) $r['id'], (string) $r['slug'], (string) $r['name'], (string) $r['default_currency'], (string) $r['default_timezone']);
    }

    public function findTenantById(string $id): ?TenantContext
    {
        $stmt = $this->pdo->prepare('SELECT * FROM tenants WHERE id = ? LIMIT 1');
        $stmt->execute([$id]);
        $r = $stmt->fetch();

        return $r === false ? null : new TenantContext((string) $r['id'], (string) $r['slug'], (string) $r['name'], (string) $r['default_currency'], (string) $r['default_timezone']);
    }

    public function updateRecordConditional(RequestContext $ctx, string $resource, string $id, array $expectedEquals, array $data): ?array
    {
        $table = $this->tableFor($resource);
        unset($data['id'], $data['tenant_id'], $data['created_at']);
        $sets = [];
        $params = [];
        foreach ($data as $k => $v) {
            $sk = self::safeIdent((string) $k);
            $sets[] = "{$sk} = ?";
            $params[] = self::normCol($sk, $v);
        }
        $wheres = ['id = ?'];
        $params[] = $id;
        if ($ctx->tenantId() !== null) {
            $wheres[] = 'tenant_id = ?';
            $params[] = $ctx->tenantId();
        }
        foreach ($expectedEquals as $k => $v) {
            $sk = self::safeIdent((string) $k);
            if ($v === null) {
                $wheres[] = "{$sk} IS NULL";
            } else {
                $wheres[] = "{$sk} = ?";
                $params[] = $v;
            }
        }
        $stmt = $this->pdo->prepare('UPDATE ' . $table . ' SET ' . implode(', ', $sets) . ' WHERE ' . implode(' AND ', $wheres));
        $stmt->execute($params);

        return $stmt->rowCount() > 0 ? $this->findScopedRecord($ctx, $resource, $id) : null;
    }

    public function softDeleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $table = $this->tableFor($resource);
        $now = $ctx->clock->nowUtc()->format('Y-m-d\TH:i:s\Z');
        $sql = "UPDATE {$table} SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL";
        $params = [$now, $id];
        if ($ctx->tenantId() !== null) {
            $sql .= ' AND tenant_id = ?';
            $params[] = $ctx->tenantId();
        }
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);

        return $stmt->rowCount() > 0;
    }

    public function restoreRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $table = $this->tableFor($resource);
        $sql = "UPDATE {$table} SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL";
        $params = [$id];
        if ($ctx->tenantId() !== null) {
            $sql .= ' AND tenant_id = ?';
            $params[] = $ctx->tenantId();
        }
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);

        return $stmt->rowCount() > 0;
    }

    public function forceDeleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        return $this->deleteRecord($ctx, $resource, $id);
    }

    public function findScopedRecordIncludingTrashed(RequestContext $ctx, string $resource, string $id): ?array
    {
        $table = $this->tableFor($resource);
        $sql = "SELECT * FROM {$table} WHERE id = ?";
        $params = [$id];
        if ($ctx->tenantId() !== null) {
            $sql .= ' AND tenant_id = ?';
            $params[] = $ctx->tenantId();
        }
        $stmt = $this->pdo->prepare($sql . ' LIMIT 1');
        $stmt->execute($params);
        $r = $stmt->fetch();

        return $r === false ? null : $r;
    }

    public function replicateRecord(RequestContext $ctx, string $resource, string $id, array $overrides = []): ?array
    {
        $src = $this->findScopedRecord($ctx, $resource, $id);
        if ($src === null) {
            return null;
        }
        unset($src['id'], $src['version'], $src['created_at'], $src['deleted_at']);

        return $this->createRecord($ctx, $resource, array_merge($src, $overrides));
    }

    // Explicit relational-limited boundaries: pivot_operations and bulk_reorder fail loudly (ADR-0004)
    public function queryAttachedPivot(RequestContext $ctx, string $pivotTable, string $parentColumn, string $parentId, string $relatedKeyColumn, string $relatedResource): array
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'PDO persistence adapter is relational-limited and disables ORM pivot operations (persistence.operations.pivot_operations = false).');
    }

    public function queryUnattachedPivot(RequestContext $ctx, string $pivotTable, string $parentColumn, string $parentId, string $relatedKeyColumn, string $relatedResource, string $search = ''): array
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'PDO persistence adapter disables ORM pivot operations (persistence.operations.pivot_operations = false).');
    }

    public function attachPivot(RequestContext $ctx, string $pivotTable, string $parentColumn, string $parentId, string $relatedKeyColumn, string $relatedId, array $pivotData = []): bool
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'PDO persistence adapter disables ORM pivot operations (persistence.operations.pivot_operations = false).');
    }

    public function detachPivot(RequestContext $ctx, string $pivotTable, string $parentColumn, string $parentId, string $relatedKeyColumn, string $relatedId): bool
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'PDO persistence adapter disables ORM pivot operations (persistence.operations.pivot_operations = false).');
    }

    public function associateRecord(RequestContext $ctx, string $resource, string $id, string $foreignKey, ?string $parentId): bool
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'PDO persistence adapter disables ORM associateRecord (relational-limited).');
    }

    public function reorderRecords(RequestContext $ctx, string $resource, array $orderedIds, string $sortColumn = 'sort_order'): void
    {
        throw new ProtocolException(ErrorCode::CAPABILITY_UNSUPPORTED, 'PDO persistence adapter disables bulk_reorder (persistence.operations.bulk_reorder = false).');
    }

    public function summarizeRecords(RequestContext $ctx, string $resource, TableQuery $query, array $summarizers): array
    {
        $table = $this->tableFor($resource);
        [, $fromJoin, $whereSql, $params] = $this->buildWhereParts($ctx, $resource, $table, $query);
        $out = [];
        foreach ($summarizers as $sum) {
            $col = self::safeIdent((string) $sum['column']);
            $t = strtolower((string) $sum['type']);
            if ($t === 'range') {
                $stmt = $this->pdo->prepare("SELECT MIN({$table}.{$col}) AS mn, MAX({$table}.{$col}) AS mx {$fromJoin} {$whereSql}");
                $stmt->execute($params);
                $row = $stmt->fetch() ?: [];
                $out["{$col}.range"] = ['min' => $row['mn'] ?? null, 'max' => $row['mx'] ?? null];
            } else {
                $fn = match ($t) { 'sum' => 'SUM', 'avg' => 'AVG', 'min' => 'MIN', 'max' => 'MAX', default => 'COUNT' };
                $stmt = $this->pdo->prepare("SELECT {$fn}({$table}.{$col}) {$fromJoin} {$whereSql}");
                $stmt->execute($params);
                $raw = $stmt->fetchColumn();
                $out["{$col}.{$t}"] = $t === 'count' ? (int) ($raw ?: 0) : ($raw === null || $raw === false ? 0 : (float) $raw);
            }
        }

        return $out;
    }

    private function tableFor(string $resource): string
    {
        return self::safeIdent($this->resourceTableMap[$resource] ?? $resource);
    }

    private function hasDeletedAt(string $resource): bool
    {
        return in_array($resource, ['customers', 'orders'], true);
    }

    private static function safeIdent(string $ident): string
    {
        if (preg_match('/^[a-zA-Z_][a-zA-Z0-9_.]*$/', $ident) !== 1) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Unsafe SQL identifier rejected: {$ident}");
        }

        return $ident;
    }

    private static function normCol(string $col, mixed $val): mixed
    {
        if ($val === null) {
            return null;
        }
        if (in_array($col, ['credit_limit', 'unit_price', 'total_amount'], true)) {
            return (float) $val;
        }
        if (in_array($col, ['sort_order', 'version', 'quantity', 'byte_size', 'fencing_token'], true)) {
            return (int) $val;
        }
        if (in_array($col, ['is_active', 'app_mfa_enabled'], true)) {
            return $val ? 1 : 0;
        }

        return $val;
    }

    private static function escapeLike(string $value): string
    {
        return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $value);
    }
}
