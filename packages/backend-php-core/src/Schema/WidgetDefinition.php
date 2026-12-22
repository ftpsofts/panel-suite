<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use Closure;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Formatting\DisplayFormatter;

/**
 * Dashboard & page widget definition (Stats, Chart, Table, Custom) with lazy auth and polling (PS-WIDGETS-001).
 */
final readonly class WidgetDefinition
{
    /**
     * @param  list<string>  $requiredCapabilities
     * @param  (Closure(RequestContext): bool)|null  $canView
     * @param  (Closure(RequestContext, PersistencePort, DisplayFormatter): array<string, mixed>)|null  $dataProvider
     */
    public function __construct(
        public string $id,
        public string $kind, // 'stats' | 'chart' | 'table' | 'custom'
        public string $label,
        public bool $lazy = false,
        public ?int $pollIntervalSeconds = null,
        public array $requiredCapabilities = [],
        public ?Closure $canView = null,
        public ?Closure $dataProvider = null,
        public int $sort = 0,
    ) {}
}
