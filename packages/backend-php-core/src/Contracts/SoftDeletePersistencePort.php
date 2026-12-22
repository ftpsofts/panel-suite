<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

/**
 * Optional persistence port for soft-delete lifecycle (trash, restore, forceDelete) and record replication.
 */
interface SoftDeletePersistencePort
{
    public function softDeleteRecord(RequestContext $ctx, string $resource, string $id): bool;

    public function restoreRecord(RequestContext $ctx, string $resource, string $id): bool;

    public function forceDeleteRecord(RequestContext $ctx, string $resource, string $id): bool;

    /**
     * @return array<string, mixed>|null
     */
    public function findScopedRecordIncludingTrashed(RequestContext $ctx, string $resource, string $id): ?array;

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>|null
     */
    public function replicateRecord(RequestContext $ctx, string $resource, string $id, array $overrides = []): ?array;
}
