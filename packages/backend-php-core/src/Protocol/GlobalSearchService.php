<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\PolicyPort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TableQuery;
use PanelSuite\Core\Schema\PanelDefinition;

/**
 * Policy- and tenant-scoped global search across authorized panel resources (PS-SEARCH-001, SCN-13).
 */
final class GlobalSearchService
{
    /**
     * @return array<string, list<array<string, mixed>>>
     */
    public function search(
        RequestContext $ctx,
        PanelDefinition $panel,
        PersistencePort $persistence,
        PolicyPort $policy,
        string $query,
        int $limitPerResource = 5,
    ): array {
        $trimmed = trim($query);
        if ($trimmed === '') {
            return [];
        }

        $limit = max(1, min(20, $limitPerResource));
        $results = [];

        foreach ($panel->resources as $resource) {
            if ($resource->searchableColumns === [] || ! $policy->authorize($ctx, $resource->slug, 'viewAny')) {
                continue;
            }
            $page = $persistence->queryRecords($ctx, $resource->slug, new TableQuery(
                search: $trimmed,
                sort: $resource->sortableColumns[0] ?? 'id',
                direction: 'asc',
                page: 1,
                perPage: $limit,
                searchableColumns: $resource->searchableColumns,
                sortableColumns: $resource->sortableColumns,
            ));

            $masked = $policy->maskedFields($ctx, $resource->slug);
            $hits = [];
            foreach ($page->rows as $row) {
                if (! $policy->authorize($ctx, $resource->slug, 'view', $row)) {
                    continue;
                }
                $details = [];
                foreach ($resource->searchableColumns as $col) {
                    if (! in_array($col, $masked, true) && isset($row[$col])) {
                        $details[$col] = (string) $row[$col];
                    }
                }
                $hits[] = [
                    'id' => (string) $row['id'],
                    'resource' => $resource->slug,
                    'route_id' => "{$resource->slug}.view",
                    'title' => (string) ($row['name'] ?? $row['order_number'] ?? $row['sku'] ?? $row['id']),
                    'details' => $details,
                ];
            }
            if ($hits !== []) {
                $results[$resource->slug] = $hits;
            }
        }

        return $results;
    }
}
