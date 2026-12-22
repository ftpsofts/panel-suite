<?php

declare(strict_types=1);

namespace PanelSuite\Core\Jobs;

use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\PolicyPort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TableQuery;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Authorized background-job Export/Import runner (PS-RES-003, ADR-0002).
 * Neutralizes CSV formula injection and re-checks RBAC at execution AND download time.
 */
final class ImportExportService
{
    public static function sanitizeCsvCell(mixed $value): string
    {
        $str = (string) ($value ?? '');
        if ($str !== '' && preg_match('/^[=+\-@\t\r]/', $str) === 1) {
            return "'" . $str;
        }

        return $str;
    }

    /**
     * @param  callable(): RequestContext  $rehydrateContext  Fresh immutable context builder per job execution (ADR-0002)
     * @param  list<string>  $columns
     * @return array{job_id: string, owner_id: string, tenant_id: ?string, resource: string, row_count: int, csv: string}
     */
    public function executeExport(
        callable $rehydrateContext,
        PersistencePort $persistence,
        PolicyPort $policy,
        string $resource,
        array $columns,
    ): array {
        $ctx = $rehydrateContext();
        if ($ctx->principal === null) {
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'Authenticated context required for export.');
        }
        if (! $policy->authorize($ctx, $resource, 'export')) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, "Export authorization revoked or denied for '{$resource}'.");
        }

        $masked = $policy->maskedFields($ctx, $resource);
        $visibleCols = array_values(array_diff($columns, $masked));

        $lines = [self::formatCsvRow($visibleCols)];
        $rowCount = 0;
        $pageNum = 1;
        do {
            $page = $persistence->queryRecords($ctx, $resource, new TableQuery(page: $pageNum, perPage: 500));
            foreach ($page->rows as $row) {
                $cells = [];
                foreach ($visibleCols as $col) {
                    $cells[] = self::sanitizeCsvCell($row[$col] ?? '');
                }
                $lines[] = self::formatCsvRow($cells);
                $rowCount++;
            }
            $pageNum++;
        } while (($pageNum - 1) * 500 < $page->total);

        return [
            'job_id' => 'exp-' . bin2hex(random_bytes(8)),
            'owner_id' => $ctx->actorId(),
            'tenant_id' => $ctx->tenantId(),
            'resource' => $resource,
            'row_count' => $rowCount,
            'csv' => implode("\n", $lines) . "\n",
        ];
    }

    public function authorizeDownload(
        RequestContext $ctx,
        PolicyPort $policy,
        string $resource,
        string $ownerId,
        ?string $tenantId,
    ): void {
        if ($ctx->principal === null) {
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'Authentication required for export download.');
        }
        if ($tenantId !== null && $ctx->tenantId() !== $tenantId) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Cross-tenant export download denied.');
        }
        if ($ctx->actorId() !== $ownerId) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Export download restricted to owning actor.');
        }
        if (! $policy->authorize($ctx, $resource, 'export')) {
            throw new ProtocolException(ErrorCode::FORBIDDEN, 'Export download authorization revoked.');
        }
    }

    /**
     * @param  list<string>  $cells
     */
    private static function formatCsvRow(array $cells): string
    {
        $escaped = [];
        foreach ($cells as $cell) {
            if (strpbrk($cell, "\",\n\r") !== false) {
                $escaped[] = '"' . str_replace('"', '""', $cell) . '"';
            } else {
                $escaped[] = $cell;
            }
        }

        return implode(',', $escaped);
    }
}
