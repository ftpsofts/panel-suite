<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Doctrine;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Query\QueryBuilder;
use Doctrine\ORM\EntityManager;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\ORMSetup;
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
use PanelSuite\Persistence\Doctrine\Entity\TenantEntity;
use Throwable;

/**
 * Doctrine ORM + DBAL relational-full persistence adapter (ADR-0004).
 */
final readonly class DoctrinePersistenceAdapter implements PersistencePort, TenantDirectoryPort, ConditionalUpdatePort, SoftDeletePersistencePort, RelationalPersistencePort
{
    private Connection $conn;

    /**
     * @param  array<string, string>  $resourceTableMap
     */
    public function __construct(
        private EntityManagerInterface $em,
        private array $resourceTableMap = [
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
        $this->conn = $this->em->getConnection();
    }

    public static function createSqliteEntityManager(string $dbPath = ':memory:'): EntityManagerInterface
    {
        $config = ORMSetup::createAttributeMetadataConfig(
            paths: [__DIR__ . '/Entity'],
            isDevMode: true,
        );
        $config->enableNativeLazyObjects(true);
        $params = $dbPath === ':memory:'
            ? ['driver' => 'pdo_sqlite', 'memory' => true]
            : ['driver' => 'pdo_sqlite', 'path' => $dbPath];
        $conn = \Doctrine\DBAL\DriverManager::getConnection($params, $config);
        $conn->executeStatement('PRAGMA foreign_keys = ON');

        return new EntityManager($conn, $config);
    }

    public function capabilities(): PersistenceCapabilities
    {
        return new PersistenceCapabilities(
            adapterId: 'panel-suite/persistence-doctrine',
            adapterVersion: '0.1.0',
            tier: 'relational-full',
            operations: [
                'joins' => true,
                'nested_relation_predicates' => true,
                'relation_sorting' => true,
                'aggregates_and_counts' => true,
                'relation_aggregates' => true,
                'polymorphic_relations' => true,
                'pivot_operations' => true,
                'pivot_duplicate_keys' => true,
                'soft_deletes' => true,
                'offset_pagination' => true,
                'cursor_pagination' => true,
                'bulk_reorder' => true,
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
        [$qb] = $this->buildScopedQuery($ctx, $resource, $table, $query, false);

        $countQb = clone $qb;
        $countQb->select('COUNT(*) AS cnt')->resetOrderBy();
        $total = (int) ($countQb->fetchOne() ?: 0);

        $sortMap = is_array($query->joinRelation['sort_map'] ?? null) ? $query->joinRelation['sort_map'] : [];
        $sortCol = in_array($query->sort, $query->sortableColumns, true) ? $query->sort : 'id';
        $sqlSortCol = self::safeIdent((string) ($sortMap[$sortCol] ?? ($table . '.' . $sortCol)));
        $dir = strtolower($query->direction) === 'desc' ? 'DESC' : 'ASC';
        $qb->orderBy($sqlSortCol, $dir);
        if ($sortCol !== 'id') {
            $qb->addOrderBy("{$table}.id", 'ASC');
        }

        $offset = max(0, ($query->page - 1) * $query->perPage);
        $qb->setMaxResults($query->perPage)->setFirstResult($offset);

        return new TablePage(
            rows: $qb->fetchAllAssociative(),
            total: $total,
            page: $query->page,
            perPage: $query->perPage,
        );
    }

    /**
     * @return array{0: QueryBuilder}
     */
    private function buildScopedQuery(RequestContext $ctx, string $resource, string $table, TableQuery $query, bool $countOnly): array
    {
        $qb = $this->conn->createQueryBuilder();
        $qb->select("{$table}.*")->from($table);

        if ($query->joinRelation !== null) {
            $relTable = self::safeIdent((string) ($query->joinRelation['table'] ?? ''));
            $localKey = self::safeIdent((string) ($query->joinRelation['local_key'] ?? ''));
            $foreignKey = self::safeIdent((string) ($query->joinRelation['foreign_key'] ?? 'id'));
            if ($relTable !== '' && $localKey !== '') {
                $joinCond = "{$table}.{$localKey} = {$relTable}.{$foreignKey}";
                if ($ctx->tenantId() !== null) {
                    $joinCond .= " AND {$relTable}.tenant_id = " . $qb->createNamedParameter($ctx->tenantId());
                }
                $qb->leftJoin($table, $relTable, $relTable, $joinCond);
                $cols = is_array($query->joinRelation['columns'] ?? null) ? $query->joinRelation['columns'] : [];
                foreach ($cols as $relCol => $alias) {
                    $qb->addSelect($relTable . '.' . self::safeIdent((string) $relCol) . ' AS ' . self::safeIdent((string) $alias));
                }
            }
        }

        if ($ctx->tenantId() !== null) {
            $qb->andWhere("{$table}.tenant_id = " . $qb->createNamedParameter($ctx->tenantId()));
        }
        if ($this->hasDeletedAt($resource)) {
            if ($query->trashed === 'only') {
                $qb->andWhere("{$table}.deleted_at IS NOT NULL");
            } elseif ($query->trashed !== 'with') {
                $qb->andWhere("{$table}.deleted_at IS NULL");
            }
        }
        foreach ($query->extraWhereEquals as $col => $val) {
            $safeCol = self::safeIdent((string) $col);
            $qb->andWhere("{$table}.{$safeCol} = " . $qb->createNamedParameter($val));
        }
        foreach ($query->filters as $col => $val) {
            $safeCol = self::safeIdent((string) $col);
            if (is_array($val) && $val !== []) {
                $phs = [];
                foreach ($val as $item) {
                    $phs[] = $qb->createNamedParameter($item);
                }
                $qb->andWhere("{$table}.{$safeCol} IN (" . implode(', ', $phs) . ')');
            } elseif ($val !== null && $val !== '') {
                $qb->andWhere("{$table}.{$safeCol} = " . $qb->createNamedParameter($val));
            }
        }

        if ($query->search !== '' && $query->searchableColumns !== []) {
            $pattern = '%' . strtolower(self::escapeLike($query->search)) . '%';
            $orExprs = [];
            foreach ($query->searchableColumns as $col) {
                $qual = str_contains($col, '.') ? self::safeIdent($col) : ($table . '.' . self::safeIdent($col));
                $p = $qb->createNamedParameter($pattern);
                $orExprs[] = "LOWER({$qual}) LIKE {$p} ESCAPE '\\'";
            }
            $qb->andWhere($qb->expr()->or(...$orExprs));
        }

        if ($query->queryBuilderAst !== null) {
            QueryBuilderValidator::assertValid(
                $query->queryBuilderAst,
                $query->allowedConstraints !== [] ? $query->allowedConstraints : $query->sortableColumns,
                $this->capabilities(),
            );
            $expr = $this->compileQbExpr($qb, $table, $query->queryBuilderAst);
            if ($expr !== null) {
                $qb->andWhere($expr);
            }
        }

        return [$qb];
    }

    /**
     * @param  array<string, mixed>  $node
     */
    private function compileQbExpr(QueryBuilder $qb, string $table, array $node): ?string
    {
        if (isset($node['rules']) && is_array($node['rules'])) {
            $comb = strtolower((string) ($node['combinator'] ?? 'and')) === 'or' ? ' OR ' : ' AND ';
            $parts = [];
            foreach ($node['rules'] as $ch) {
                if (is_array($ch)) {
                    $sub = $this->compileQbExpr($qb, $table, $ch);
                    if ($sub !== null) {
                        $parts[] = $sub;
                    }
                }
            }

            return $parts !== [] ? ('(' . implode($comb, $parts) . ')') : null;
        }

        $constraint = (string) ($node['constraint'] ?? '');
        $op = (string) ($node['operator'] ?? 'equals');
        $val = $node['value'] ?? null;
        $col = str_contains($constraint, '.') ? self::safeIdent($constraint) : ($table . '.' . self::safeIdent($constraint));

        return match ($op) {
            'equals' => "{$col} = " . $qb->createNamedParameter(self::normCol($constraint, $val)),
            'not_equals' => "{$col} != " . $qb->createNamedParameter(self::normCol($constraint, $val)),
            'gt', 'after' => "{$col} > " . $qb->createNamedParameter(self::normCol($constraint, $val)),
            'gte' => "{$col} >= " . $qb->createNamedParameter(self::normCol($constraint, $val)),
            'lt', 'before' => "{$col} < " . $qb->createNamedParameter(self::normCol($constraint, $val)),
            'lte' => "{$col} <= " . $qb->createNamedParameter(self::normCol($constraint, $val)),
            'is_true' => "{$col} = 1",
            'is_false' => "{$col} = 0",
            'in' => $col . ' IN (' . implode(', ', array_map(static fn ($x) => $qb->createNamedParameter($x), is_array($val) ? $val : [$val])) . ')',
            'contains' => "LOWER({$col}) LIKE " . $qb->createNamedParameter('%' . strtolower(self::escapeLike((string) $val)) . '%') . " ESCAPE '\\'",
            'starts_with' => "LOWER({$col}) LIKE " . $qb->createNamedParameter(strtolower(self::escapeLike((string) $val)) . '%') . " ESCAPE '\\'",
            'ends_with' => "LOWER({$col}) LIKE " . $qb->createNamedParameter('%' . strtolower(self::escapeLike((string) $val))) . " ESCAPE '\\'",
            default => null,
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
        $row = $this->conn->fetchAssociative($sql . ' LIMIT 1', $params);

        return $row === false ? null : $row;
    }

    public function createRecord(RequestContext $ctx, string $resource, array $data): array
    {
        $table = $this->tableFor($resource);
        $id = $data['id'] ?? $this->generateId($resource);
        $now = $ctx->clock->nowUtc()->format('Y-m-d\TH:i:s\Z');

        $payload = array_merge($data, ['id' => $id, 'tenant_id' => $ctx->tenantId()]);
        if ($this->hasVersionColumn($resource)) {
            $payload['version'] = 1;
        }
        if ($this->hasCreatedAtColumn($resource)) {
            $payload['created_at'] = $now;
        }

        $clean = [];
        foreach ($payload as $k => $v) {
            $clean[self::safeIdent((string) $k)] = self::normCol((string) $k, $v);
        }
        $this->conn->insert($table, $clean);

        return $this->findScopedRecord($ctx, $resource, (string) $id) ?? $clean;
    }

    public function updateRecordOptimistic(RequestContext $ctx, string $resource, string $id, int $expectedVersion, array $data): ?array
    {
        $table = $this->tableFor($resource);
        unset($data['id'], $data['tenant_id'], $data['version'], $data['created_at']);
        $clean = ['version' => $expectedVersion + 1];
        foreach ($data as $k => $v) {
            $clean[self::safeIdent((string) $k)] = self::normCol((string) $k, $v);
        }
        $criteria = ['id' => $id, 'version' => $expectedVersion];
        if ($ctx->tenantId() !== null) {
            $criteria['tenant_id'] = $ctx->tenantId();
        }
        $affected = $this->conn->update($table, $clean, $criteria);
        if ($affected === 0) {
            return null;
        }

        return $this->findScopedRecord($ctx, $resource, $id);
    }

    public function deleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $criteria = ['id' => $id];
        if ($ctx->tenantId() !== null) {
            $criteria['tenant_id'] = $ctx->tenantId();
        }

        return $this->conn->delete($this->tableFor($resource), $criteria) > 0;
    }

    public function existsScoped(RequestContext $ctx, string $resource, string $id): bool
    {
        return $this->findScopedRecord($ctx, $resource, $id) !== null;
    }

    public function transaction(callable $fn): mixed
    {
        return $this->em->wrapInTransaction(static fn (): mixed => $fn());
    }

    public function healthCheck(): bool
    {
        try {
            $this->conn->fetchOne('SELECT 1');

            return true;
        } catch (Throwable) {
            return false;
        }
    }

    public function findTenantBySlug(string $slug): ?TenantContext
    {
        $entity = $this->em->getRepository(TenantEntity::class)->findOneBy(['slug' => $slug]);
        if (! $entity instanceof TenantEntity) {
            return null;
        }

        return new TenantContext(
            id: $entity->id,
            slug: $entity->slug,
            name: $entity->name,
            defaultCurrency: $entity->defaultCurrency,
            defaultTimezone: $entity->defaultTimezone,
        );
    }

    public function findTenantById(string $id): ?TenantContext
    {
        $entity = $this->em->find(TenantEntity::class, $id);
        if (! $entity instanceof TenantEntity) {
            return null;
        }

        return new TenantContext(
            id: $entity->id,
            slug: $entity->slug,
            name: $entity->name,
            defaultCurrency: $entity->defaultCurrency,
            defaultTimezone: $entity->defaultTimezone,
        );
    }

    public function updateRecordConditional(RequestContext $ctx, string $resource, string $id, array $expectedEquals, array $data): ?array
    {
        $table = $this->tableFor($resource);
        unset($data['id'], $data['tenant_id'], $data['created_at']);
        $sets = [];
        $params = [];
        foreach ($data as $k => $v) {
            $sets[] = self::safeIdent((string) $k) . ' = ?';
            $params[] = self::normCol((string) $k, $v);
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
        $affected = $this->conn->executeStatement('UPDATE ' . $table . ' SET ' . implode(', ', $sets) . ' WHERE ' . implode(' AND ', $wheres), $params);
        if ($affected === 0) {
            return null;
        }

        return $this->findScopedRecord($ctx, $resource, $id);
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

        return $this->conn->executeStatement($sql, $params) > 0;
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

        return $this->conn->executeStatement($sql, $params) > 0;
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
        $row = $this->conn->fetchAssociative($sql . ' LIMIT 1', $params);

        return $row === false ? null : $row;
    }

    public function replicateRecord(RequestContext $ctx, string $resource, string $id, array $overrides = []): ?array
    {
        $existing = $this->findScopedRecord($ctx, $resource, $id);
        if ($existing === null) {
            return null;
        }
        unset($existing['id'], $existing['version'], $existing['created_at'], $existing['deleted_at']);

        return $this->createRecord($ctx, $resource, array_merge($existing, $overrides));
    }

    public function queryAttachedPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedResource,
    ): array {
        $pt = self::safeIdent($pivotTable);
        $pc = self::safeIdent($parentColumn);
        $rc = self::safeIdent($relatedKeyColumn);
        $rel = $this->tableFor($relatedResource);

        $sql = "SELECT {$rel}.*, {$pt}.sort_order AS pivot_sort_order FROM {$rel} INNER JOIN {$pt} ON {$pt}.{$rc} = {$rel}.id WHERE {$pt}.{$pc} = ?";
        $params = [$parentId];
        if ($ctx->tenantId() !== null) {
            $sql .= " AND {$rel}.tenant_id = ? AND {$pt}.tenant_id = ?";
            $params[] = $ctx->tenantId();
            $params[] = $ctx->tenantId();
        }

        return $this->conn->fetchAllAssociative($sql . " ORDER BY {$pt}.sort_order ASC, {$rel}.id ASC", $params);
    }

    public function queryUnattachedPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedResource,
        string $search = '',
    ): array {
        $pt = self::safeIdent($pivotTable);
        $pc = self::safeIdent($parentColumn);
        $rc = self::safeIdent($relatedKeyColumn);
        $rel = $this->tableFor($relatedResource);

        $clauses = [];
        $params = [];
        if ($ctx->tenantId() !== null) {
            $clauses[] = "{$rel}.tenant_id = ?";
            $params[] = $ctx->tenantId();
        }
        $subTenant = $ctx->tenantId() !== null ? " AND {$pt}.tenant_id = ?" : '';
        $clauses[] = "NOT EXISTS (SELECT 1 FROM {$pt} WHERE {$pt}.{$rc} = {$rel}.id AND {$pt}.{$pc} = ?{$subTenant})";
        $params[] = $parentId;
        if ($ctx->tenantId() !== null) {
            $params[] = $ctx->tenantId();
        }
        if ($search !== '') {
            $clauses[] = "LOWER({$rel}.label) LIKE ? ESCAPE '\\'";
            $params[] = '%' . strtolower(self::escapeLike($search)) . '%';
        }

        return $this->conn->fetchAllAssociative(
            "SELECT * FROM {$rel} WHERE " . implode(' AND ', $clauses) . " ORDER BY {$rel}.id ASC LIMIT 100",
            $params,
        );
    }

    public function attachPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedId,
        array $pivotData = [],
    ): bool {
        $pt = self::safeIdent($pivotTable);
        $pc = self::safeIdent($parentColumn);
        $rc = self::safeIdent($relatedKeyColumn);
        $params = [$parentId, $relatedId];
        $sql = "SELECT 1 FROM {$pt} WHERE {$pc} = ? AND {$rc} = ?";
        if ($ctx->tenantId() !== null) {
            $sql .= ' AND tenant_id = ?';
            $params[] = $ctx->tenantId();
        }
        if ($this->conn->fetchOne($sql . ' LIMIT 1', $params) !== false) {
            return true;
        }
        $this->conn->insert($pt, [
            'id' => $pivotData['id'] ?? ('pt-' . bin2hex(random_bytes(8))),
            'tenant_id' => $ctx->tenantId(),
            $pc => $parentId,
            $rc => $relatedId,
            'sort_order' => (int) ($pivotData['sort_order'] ?? 0),
        ]);

        return true;
    }

    public function detachPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedId,
    ): bool {
        $criteria = [
            self::safeIdent($parentColumn) => $parentId,
            self::safeIdent($relatedKeyColumn) => $relatedId,
        ];
        if ($ctx->tenantId() !== null) {
            $criteria['tenant_id'] = $ctx->tenantId();
        }

        return $this->conn->delete(self::safeIdent($pivotTable), $criteria) > 0;
    }

    public function associateRecord(RequestContext $ctx, string $resource, string $id, string $foreignKey, ?string $parentId): bool
    {
        $criteria = ['id' => $id];
        if ($ctx->tenantId() !== null) {
            $criteria['tenant_id'] = $ctx->tenantId();
        }

        return $this->conn->update($this->tableFor($resource), [self::safeIdent($foreignKey) => $parentId], $criteria) > 0;
    }

    public function reorderRecords(RequestContext $ctx, string $resource, array $orderedIds, string $sortColumn = 'sort_order'): void
    {
        $table = $this->tableFor($resource);
        $col = self::safeIdent($sortColumn);
        foreach ($orderedIds as $idx => $id) {
            $criteria = ['id' => $id];
            if ($ctx->tenantId() !== null) {
                $criteria['tenant_id'] = $ctx->tenantId();
            }
            $this->conn->update($table, [$col => $idx + 1], $criteria);
        }
    }

    public function summarizeRecords(RequestContext $ctx, string $resource, TableQuery $query, array $summarizers): array
    {
        $table = $this->tableFor($resource);
        [$qb] = $this->buildScopedQuery($ctx, $resource, $table, $query, true);
        $qb->resetOrderBy();

        $out = [];
        foreach ($summarizers as $sum) {
            $col = self::safeIdent((string) $sum['column']);
            $type = strtolower((string) $sum['type']);
            $q = clone $qb;
            if ($type === 'range') {
                $row = $q->select("MIN({$table}.{$col}) AS mn", "MAX({$table}.{$col}) AS mx")->fetchAssociative();
                $out["{$col}.range"] = ['min' => $row['mn'] ?? null, 'max' => $row['mx'] ?? null];
            } else {
                $fn = match ($type) {
                    'sum' => 'SUM',
                    'avg' => 'AVG',
                    'min' => 'MIN',
                    'max' => 'MAX',
                    default => 'COUNT',
                };
                $raw = $q->select("{$fn}({$table}.{$col}) AS v")->fetchOne();
                $out["{$col}.{$type}"] = $type === 'count' ? (int) ($raw ?: 0) : ($raw === null || $raw === false ? 0 : (float) $raw);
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

    private function hasVersionColumn(string $resource): bool
    {
        return in_array($resource, ['customers', 'orders', 'products'], true);
    }

    private function hasCreatedAtColumn(string $resource): bool
    {
        return in_array($resource, ['customers', 'orders', 'products', 'attachments', 'notifications'], true);
    }

    private function generateId(string $resource): string
    {
        $prefix = substr($resource, 0, 1);

        return $prefix . '-' . bin2hex(random_bytes(8));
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
