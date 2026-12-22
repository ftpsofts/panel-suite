<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

final readonly class PanelDefinition
{
    /**
     * @param  array<string, ResourceDefinition>  $resources
     * @param  list<string>  $requiredCapabilities
     * @param  list<string>  $allowedOrigins
     * @param  list<PageDefinition>  $pages
     * @param  list<string|array<string, mixed>>  $navigationGroups
     * @param  list<array<string, mixed>>  $clusters
     * @param  array<string, string>  $colors
     * @param  list<WidgetDefinition|array<string, mixed>>  $widgets
     * @param  list<mixed>  $plugins
     */
    public function __construct(
        public string $id,
        public string $brandName,
        public string $routePrefix = '/panels/admin',
        public string $schemaDefinitionVersion = '1.0.0',
        public array $resources = [],
        public array $requiredCapabilities = [],
        public array $allowedOrigins = ['http://localhost'],
        public array $pages = [],
        public array $navigationGroups = [],
        public array $clusters = [],
        public array $colors = ['primary' => '#2563eb'],
        public bool $tenancyRequired = false,
        public array $widgets = [],
        public array $plugins = [],
    ) {}

    public function resource(string $slug): ?ResourceDefinition
    {
        return $this->resources[$slug] ?? null;
    }

    public function page(string $slug): ?PageDefinition
    {
        foreach ($this->pages as $page) {
            if ($page->slug === $slug) {
                return $page;
            }
        }

        return null;
    }
}
