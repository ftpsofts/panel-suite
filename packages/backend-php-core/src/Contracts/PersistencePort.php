<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

interface PersistencePort
{
    public function capabilities(): PersistenceCapabilities;

    public function queryRecords(RequestContext $ctx, string $resource, TableQuery $query): TablePage;

    /**
     * @return array<string, mixed>|null
     */
    public function findScopedRecord(RequestContext $ctx, string $resource, string $id): ?array;

    /**
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    public function createRecord(RequestContext $ctx, string $resource, array $data): array;

    /**
     * Optimistic version-checked update (ADR-0001 / ADR-0004).
     * Returns null when record is missing or version mismatch occurs.
     *
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>|null
     */
    public function updateRecordOptimistic(RequestContext $ctx, string $resource, string $id, int $expectedVersion, array $data): ?array;

    public function deleteRecord(RequestContext $ctx, string $resource, string $id): bool;

    public function existsScoped(RequestContext $ctx, string $resource, string $id): bool;

    /**
     * Synchronous single-request transaction boundary (never held across user interaction).
     *
     * @template T
     * @param  callable(): T  $fn
     * @return T
     */
    public function transaction(callable $fn): mixed;

    public function healthCheck(): bool;
}
