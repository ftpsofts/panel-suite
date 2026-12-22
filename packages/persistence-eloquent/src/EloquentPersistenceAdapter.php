<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Eloquent;

use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;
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
use PanelSuite\Core\Schema\QueryBuilderValidator;
use Throwable;

/**
 * Eloquent / Illuminate Database persistence adapter implementing PersistencePort (ADR-0004).
 * Applies tenant scoping BEFORE search, sort, count, and pagination.
 */
final readonly class EloquentPersistenceAdapter implements PersistencePort, TenantDirectoryPort, ConditionalUpdatePort, SoftDeletePersistencePort, RelationalPersistencePort
{
    /**
     * @param  array<string, string>  $resourceTableMap  resource slug => table name
     */
    public function __construct(
        private ConnectionInterface $db,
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
    ) {}

    public function capabilities(): PersistenceCapabilities
    {
        return new PersistenceCapabilities(
            adapterId: 'panel-suite/persistence-eloquent',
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
                'pessimistic_row_locking' => false, // SQLite compatible baseline; Postgres/MySQL enable row locks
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
        $builder = $this->buildScopedQuery($ctx, $resource, $table, $query);

        $total = (int) (clone $builder)->count();

        $sortMap = is_array($query->joinRelation['sort_map'] ?? null) ? $query->joinRelation['sort_map'] : [];
        $sortCol = in_array($query->sort, $query->sortableColumns, true) ? $query->sort : 'id';
        $sqlSortCol = $sortMap[$sortCol] ?? ($table . '.' . $sortCol);
        $dir = strtolower($query->direction) === 'desc' ? 'desc' : 'asc';
        $builder->orderBy($sqlSortCol, $dir);
        if ($sortCol !== 'id') {
            $builder->orderBy($table . '.id', 'asc'); // Deterministic pagination tie-breaker
        }

        $offset = max(0, ($query->page - 1) * $query->perPage);
        $rows = $builder->limit($query->perPage)->offset($offset)->get()->map(
            static fn (object $row): array => (array) $row,
        )->all();

        return new TablePage(
            rows: $rows,
            total: $total,
            page: $query->page,
            perPage: $query->perPage,
        );
    }

    private function buildScopedQuery(RequestContext $ctx, string $resource, string $table, TableQuery $query): Builder
    {
        $builder = $this->db->table($table)->select($table . '.*');

        if ($query->joinRelation !== null) {
            $relTable = (string) ($query->joinRelation['table'] ?? '');
            $localKey = (string) ($query->joinRelation['local_key'] ?? '');
            $foreignKey = (string) ($query->joinRelation['foreign_key'] ?? 'id');
            if ($relTable !== '' && $localKey !== '') {
                $builder->leftJoin($relTable, function ($join) use ($table, $relTable, $localKey, $foreignKey, $ctx): void {
                    $join->on("{$table}.{$localKey}", '=', "{$relTable}.{$foreignKey}");
                    if ($ctx->tenantId() !== null) {
                        $join->where("{$relTable}.tenant_id", '=', $ctx->tenantId());
                    }
                });
                $cols = is_array($query->joinRelation['columns'] ?? null) ? $query->joinRelation['columns'] : [];
                foreach ($cols as $relCol => $alias) {
                    $builder->addSelect("{$relTable}.{$relCol} as {$alias}");
                }
            }
        }

        // Mandatory pre-search, pre-count, pre-pagination tenant scope (ADR-0004)
        if ($ctx->tenantId() !== null) {
            $builder->where("{$table}.tenant_id", '=', $ctx->tenantId());
        }
        if ($this->hasDeletedAt($resource)) {
            if ($query->trashed === 'only') {
                $builder->whereNotNull("{$table}.deleted_at");
            } elseif ($query->trashed !== 'with') {
                $builder->whereNull("{$table}.deleted_at");
            }
        }
        foreach ($query->extraWhereEquals as $col => $val) {
            $builder->where("{$table}.{$col}", '=', $val);
        }
        foreach ($query->filters as $col => $val) {
            if (is_array($val)) {
                $builder->whereIn("{$table}.{$col}", $val);
            } elseif ($val !== null && $val !== '') {
                $builder->where("{$table}.{$col}", '=', $val);
            }
        }

        if ($query->search !== '' && $query->searchableColumns !== []) {
            $escaped = self::escapeLike($query->search);
            $pattern = '%' . strtolower($escaped) . '%';
            $builder->where(function ($sub) use ($query, $table, $pattern): void {
                foreach ($query->searchableColumns as $col) {
                    $qual = str_contains($col, '.') ? $col : "{$table}.{$col}";
                    $sub->orWhereRaw('LOWER(' . $qual . ") LIKE ? ESCAPE '\\'", [$pattern]);
                }
            });
        }

        if ($query->queryBuilderAst !== null) {
            QueryBuilderValidator::assertValid(
                $query->queryBuilderAst,
                $query->allowedConstraints !== [] ? $query->allowedConstraints : $query->sortableColumns,
                $this->capabilities(),
            );
            $this->applyQueryBuilderNode($builder, $table, $query->queryBuilderAst);
        }

        return $builder;
    }

    /**
     * @param  array<string, mixed>  $node
     */
    private function applyQueryBuilderNode(Builder $builder, string $table, array $node, string $boolean = 'and'): void
    {
        if (isset($node['rules']) && is_array($node['rules'])) {
            $combinator = strtolower((string) ($node['combinator'] ?? 'and'));
            $method = $boolean === 'or' ? 'orWhere' : 'where';
            $builder->{$method}(function (Builder $group) use ($table, $node, $combinator): void {
                foreach ($node['rules'] as $idx => $child) {
                    if (is_array($child)) {
                        $this->applyQueryBuilderNode($group, $table, $child, $idx === 0 ? 'and' : $combinator);
                    }
                }
            });

            return;
        }

        $constraint = (string) ($node['constraint'] ?? '');
        $operator = (string) ($node['operator'] ?? 'equals');
        $val = $node['value'] ?? null;
        $col = str_contains($constraint, '.') ? $constraint : "{$table}.{$constraint}";
        $whereFn = $boolean === 'or' ? 'orWhere' : 'where';
        $whereRawFn = $boolean === 'or' ? 'orWhereRaw' : 'whereRaw';

        match ($operator) {
            'equals' => $builder->{$whereFn}($col, '=', $val),
            'not_equals' => $builder->{$whereFn}($col, '!=', $val),
            'gt', 'after' => $builder->{$whereFn}($col, '>', $val),
            'gte' => $builder->{$whereFn}($col, '>=', $val),
            'lt', 'before' => $builder->{$whereFn}($col, '<', $val),
            'lte' => $builder->{$whereFn}($col, '<=', $val),
            'is_true' => $builder->{$whereFn}($col, '=', 1),
            'is_false' => $builder->{$whereFn}($col, '=', 0),
            'in' => $boolean === 'or'
                ? $builder->orWhereIn($col, is_array($val) ? $val : [$val])
                : $builder->whereIn($col, is_array($val) ? $val : [$val]),
            'contains' => $builder->{$whereRawFn}('LOWER(' . $col . ") LIKE ? ESCAPE '\\'", ['%' . strtolower(self::escapeLike((string) $val)) . '%']),
            'starts_with' => $builder->{$whereRawFn}('LOWER(' . $col . ") LIKE ? ESCAPE '\\'", [strtolower(self::escapeLike((string) $val)) . '%']),
            'ends_with' => $builder->{$whereRawFn}('LOWER(' . $col . ") LIKE ? ESCAPE '\\'", ['%' . strtolower(self::escapeLike((string) $val))]),
            default => null,
        };
    }

    public function findScopedRecord(RequestContext $ctx, string $resource, string $id): ?array
    {
        $table = $this->tableFor($resource);
        $builder = $this->db->table($table)->where('id', '=', $id);
        if ($ctx->tenantId() !== null) {
            $builder->where('tenant_id', '=', $ctx->tenantId());
        }
        if ($this->hasDeletedAt($resource)) {
            $builder->whereNull('deleted_at');
        }
        $row = $builder->first();

        return $row === null ? null : (array) $row;
    }

    public function createRecord(RequestContext $ctx, string $resource, array $data): array
    {
        $table = $this->tableFor($resource);
        $id = $data['id'] ?? $this->generateId($resource);
        $now = $ctx->clock->nowUtc()->format('Y-m-d\TH:i:s\Z');

        $payload = array_merge($data, [
            'id' => $id,
            'tenant_id' => $ctx->tenantId(),
        ]);
        if ($this->hasVersionColumn($resource)) {
            $payload['version'] = 1;
        }
        if ($this->hasCreatedAtColumn($resource)) {
            $payload['created_at'] = $now;
        }

        $this->db->table($table)->insert($payload);

        return $this->findScopedRecord($ctx, $resource, (string) $id) ?? $payload;
    }

    public function updateRecordOptimistic(RequestContext $ctx, string $resource, string $id, int $expectedVersion, array $data): ?array
    {
        $table = $this->tableFor($resource);
        unset($data['id'], $data['tenant_id'], $data['version'], $data['created_at']);

        $builder = $this->db->table($table)
            ->where('id', '=', $id)
            ->where('version', '=', $expectedVersion);

        if ($ctx->tenantId() !== null) {
            $builder->where('tenant_id', '=', $ctx->tenantId());
        }

        $data['version'] = $expectedVersion + 1;
        $affected = $builder->update($data);
        if ($affected === 0) {
            return null;
        }

        return $this->findScopedRecord($ctx, $resource, $id);
    }

    public function deleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $table = $this->tableFor($resource);
        $builder = $this->db->table($table)->where('id', '=', $id);
        if ($ctx->tenantId() !== null) {
            $builder->where('tenant_id', '=', $ctx->tenantId());
        }

        return $builder->delete() > 0;
    }

    public function existsScoped(RequestContext $ctx, string $resource, string $id): bool
    {
        return $this->findScopedRecord($ctx, $resource, $id) !== null;
    }

    public function transaction(callable $fn): mixed
    {
        $this->db->beginTransaction();
        try {
            $result = $fn();
            $this->db->commit();

            return $result;
        } catch (Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }

    public function healthCheck(): bool
    {
        try {
            $this->db->select('SELECT 1');

            return true;
        } catch (Throwable) {
            return false;
        }
    }

    public function findTenantBySlug(string $slug): ?TenantContext
    {
        $row = $this->db->table('tenants')->where('slug', '=', $slug)->first();
        if ($row === null) {
            return null;
        }
        $data = (array) $row;

        return new TenantContext(
            id: (string) $data['id'],
            slug: (string) $data['slug'],
            name: (string) $data['name'],
        );
    }

    public function findTenantById(string $id): ?TenantContext
    {
        $row = $this->db->table('tenants')->where('id', '=', $id)->first();
        if ($row === null) {
            return null;
        }
        $data = (array) $row;

        return new TenantContext(
            id: (string) $data['id'],
            slug: (string) $data['slug'],
            name: (string) $data['name'],
        );
    }

    public function updateRecordConditional(
        RequestContext $ctx,
        string $resource,
        string $id,
        array $expectedEquals,
        array $data,
    ): ?array {
        $table = $this->tableFor($resource);
        unset($data['id'], $data['tenant_id'], $data['created_at']);

        $builder = $this->db->table($table)->where('id', '=', $id);
        if ($ctx->tenantId() !== null) {
            $builder->where('tenant_id', '=', $ctx->tenantId());
        }
        foreach ($expectedEquals as $col => $val) {
            if ($val === null) {
                $builder->whereNull($col);
            } else {
                $builder->where($col, '=', $val);
            }
        }

        $affected = $builder->update($data);
        if ($affected === 0) {
            return null;
        }

        return $this->findScopedRecord($ctx, $resource, $id);
    }

    public function softDeleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $table = $this->tableFor($resource);
        $now = $ctx->clock->nowUtc()->format('Y-m-d\TH:i:s\Z');
        $builder = $this->db->table($table)->where('id', '=', $id)->whereNull('deleted_at');
        if ($ctx->tenantId() !== null) {
            $builder->where('tenant_id', '=', $ctx->tenantId());
        }

        return $builder->update(['deleted_at' => $now]) > 0;
    }

    public function restoreRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        $table = $this->tableFor($resource);
        $builder = $this->db->table($table)->where('id', '=', $id)->whereNotNull('deleted_at');
        if ($ctx->tenantId() !== null) {
            $builder->where('tenant_id', '=', $ctx->tenantId());
        }

        return $builder->update(['deleted_at' => null]) > 0;
    }

    public function forceDeleteRecord(RequestContext $ctx, string $resource, string $id): bool
    {
        return $this->deleteRecord($ctx, $resource, $id);
    }

    public function findScopedRecordIncludingTrashed(RequestContext $ctx, string $resource, string $id): ?array
    {
        $table = $this->tableFor($resource);
        $builder = $this->db->table($table)->where('id', '=', $id);
        if ($ctx->tenantId() !== null) {
            $builder->where('tenant_id', '=', $ctx->tenantId());
        }
        $row = $builder->first();

        return $row === null ? null : (array) $row;
    }

    public function replicateRecord(RequestContext $ctx, string $resource, string $id, array $overrides = []): ?array
    {
        $source = $this->findScopedRecord($ctx, $resource, $id);
        if ($source === null) {
            return null;
        }
        unset($source['id'], $source['version'], $source['created_at'], $source['deleted_at']);
        $payload = array_merge($source, $overrides);

        return $this->createRecord($ctx, $resource, $payload);
    }

    public function queryAttachedPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedResource,
    ): array {
        $relTable = $this->tableFor($relatedResource);
        $builder = $this->db->table($relTable)
            ->join($pivotTable, "{$pivotTable}.{$relatedKeyColumn}", '=', "{$relTable}.id")
            ->where("{$pivotTable}.{$parentColumn}", '=', $parentId)
            ->select(["{$relTable}.*", "{$pivotTable}.sort_order as pivot_sort_order"]);

        if ($ctx->tenantId() !== null) {
            $builder->where("{$relTable}.tenant_id", '=', $ctx->tenantId())
                ->where("{$pivotTable}.tenant_id", '=', $ctx->tenantId());
        }

        return $builder->orderBy("{$pivotTable}.sort_order", 'asc')->orderBy("{$relTable}.id", 'asc')
            ->get()
            ->map(static fn (object $row): array => (array) $row)
            ->all();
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
        $relTable = $this->tableFor($relatedResource);
        $builder = $this->db->table($relTable);
        if ($ctx->tenantId() !== null) {
            $builder->where("{$relTable}.tenant_id", '=', $ctx->tenantId());
        }
        $builder->whereNotExists(function (Builder $sub) use ($pivotTable, $parentColumn, $parentId, $relatedKeyColumn, $relTable, $ctx): void {
            $sub->selectRaw('1')
                ->from($pivotTable)
                ->whereColumn("{$pivotTable}.{$relatedKeyColumn}", "{$relTable}.id")
                ->where("{$pivotTable}.{$parentColumn}", '=', $parentId);
            if ($ctx->tenantId() !== null) {
                $sub->where("{$pivotTable}.tenant_id", '=', $ctx->tenantId());
            }
        });
        if ($search !== '') {
            $pattern = '%' . strtolower(self::escapeLike($search)) . '%';
            $builder->whereRaw('LOWER(' . $relTable . ".label) LIKE ? ESCAPE '\\'", [$pattern]);
        }

        return $builder->orderBy("{$relTable}.id", 'asc')
            ->limit(100)
            ->get()
            ->map(static fn (object $row): array => (array) $row)
            ->all();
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
        $already = $this->db->table($pivotTable)
            ->where($parentColumn, '=', $parentId)
            ->where($relatedKeyColumn, '=', $relatedId)
            ->when($ctx->tenantId() !== null, static fn (Builder $b) => $b->where('tenant_id', '=', $ctx->tenantId()))
            ->exists();
        if ($already) {
            return true;
        }

        $row = array_merge($pivotData, [
            'id' => $pivotData['id'] ?? ('pt-' . bin2hex(random_bytes(8))),
            'tenant_id' => $ctx->tenantId(),
            $parentColumn => $parentId,
            $relatedKeyColumn => $relatedId,
        ]);

        return $this->db->table($pivotTable)->insert($row);
    }

    public function detachPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedId,
    ): bool {
        $builder = $this->db->table($pivotTable)
            ->where($parentColumn, '=', $parentId)
            ->where($relatedKeyColumn, '=', $relatedId);
        if ($ctx->tenantId() !== null) {
            $builder->where('tenant_id', '=', $ctx->tenantId());
        }

        return $builder->delete() > 0;
    }

    public function associateRecord(
        RequestContext $ctx,
        string $resource,
        string $id,
        string $foreignKey,
        ?string $parentId,
    ): bool {
        $table = $this->tableFor($resource);
        $builder = $this->db->table($table)->where('id', '=', $id);
        if ($ctx->tenantId() !== null) {
            $builder->where('tenant_id', '=', $ctx->tenantId());
        }

        return $builder->update([$foreignKey => $parentId]) > 0;
    }

    public function reorderRecords(
        RequestContext $ctx,
        string $resource,
        array $orderedIds,
        string $sortColumn = 'sort_order',
    ): void {
        $table = $this->tableFor($resource);
        foreach ($orderedIds as $index => $recordId) {
            $builder = $this->db->table($table)->where('id', '=', $recordId);
            if ($ctx->tenantId() !== null) {
                $builder->where('tenant_id', '=', $ctx->tenantId());
            }
            $builder->update([$sortColumn => $index + 1]);
        }
    }

    public function summarizeRecords(
        RequestContext $ctx,
        string $resource,
        TableQuery $query,
        array $summarizers,
    ): array {
        $table = $this->tableFor($resource);
        $base = $this->buildScopedQuery($ctx, $resource, $table, $query);
        $results = [];

        foreach ($summarizers as $sum) {
            $col = (string) $sum['column'];
            $type = strtolower((string) $sum['type']);
            $key = "{$col}.{$type}";
            $qualCol = "{$table}.{$col}";
            $q = clone $base;
            $results[$key] = match ($type) {
                'sum' => (float) ($q->sum($qualCol) ?? 0),
                'avg' => (float) ($q->avg($qualCol) ?? 0),
                'count' => (int) $q->count($qualCol),
                'min' => $q->min($qualCol),
                'max' => $q->max($qualCol),
                'range' => ['min' => (clone $q)->min($qualCol), 'max' => (clone $q)->max($qualCol)],
                default => null,
            };
        }

        return $results;
    }

    private function tableFor(string $resource): string
    {
        return $this->resourceTableMap[$resource] ?? $resource;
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

    private static function escapeLike(string $value): string
    {
        return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $value);
    }

    private function generateId(string $resource): string
    {
        return substr($resource, 0, 1) . '-' . bin2hex(random_bytes(8));
    }
}
