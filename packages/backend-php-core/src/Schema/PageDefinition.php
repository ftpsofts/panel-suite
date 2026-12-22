<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use Closure;
use PanelSuite\Core\Contracts\RequestContext;

/**
 * Custom panel page, cluster, and navigation group definitions (PS-PANELS-004).
 */
final readonly class PageDefinition
{
    /**
     * @param  (Closure(RequestContext): bool)|null  $canAccess
     * @param  (Closure(RequestContext): (string|int|null))|null  $badge
     * @param  (Closure(RequestContext): array<string, mixed>)|null  $dataProvider
     * @param  list<array{label: string, route_id: ?string}>  $breadcrumbs
     */
    public function __construct(
        public string $slug,
        public string $label,
        public ?string $navigationGroup = null,
        public ?string $cluster = null,
        public ?string $icon = null,
        public int $sort = 0,
        public ?Closure $canAccess = null,
        public ?Closure $badge = null,
        public string $badgeColor = 'primary',
        public ?Closure $dataProvider = null,
        public array $breadcrumbs = [],
    ) {}
}
