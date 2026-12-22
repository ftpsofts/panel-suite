<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

/**
 * Optional persistence port for pivot attach/detach, associate/dissociate, reorder, and table summaries (PS-RES-002, PS-TABLES-002).
 */
interface RelationalPersistencePort
{
    /**
     * @return list<array<string, mixed>>
     */
    public function queryAttachedPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedResource,
    ): array;

    /**
     * Scopes candidate unattached records by current tenant and excludes rows already linked on pivot.
     *
     * @return list<array<string, mixed>>
     */
    public function queryUnattachedPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedResource,
        string $search = '',
    ): array;

    /**
     * @param  array<string, mixed>  $pivotData
     */
    public function attachPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedId,
        array $pivotData = [],
    ): bool;

    public function detachPivot(
        RequestContext $ctx,
        string $pivotTable,
        string $parentColumn,
        string $parentId,
        string $relatedKeyColumn,
        string $relatedId,
    ): bool;

    public function associateRecord(
        RequestContext $ctx,
        string $resource,
        string $id,
        string $foreignKey,
        ?string $parentId,
    ): bool;

    /**
     * @param  list<string>  $orderedIds
     */
    public function reorderRecords(
        RequestContext $ctx,
        string $resource,
        array $orderedIds,
        string $sortColumn = 'sort_order',
    ): void;

    /**
     * @param  list<array{column: string, type: string, label?: string}>  $summarizers
     * @return array<string, mixed>
     */
    public function summarizeRecords(
        RequestContext $ctx,
        string $resource,
        TableQuery $query,
        array $summarizers,
    ): array;
}
