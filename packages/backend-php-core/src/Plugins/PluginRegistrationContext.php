<?php

declare(strict_types=1);

namespace PanelSuite\Core\Plugins;

use Closure;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\PageDefinition;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Core\Schema\WidgetDefinition;

/**
 * Isolated per-panel plugin registration context preventing silent ID collisions or mutable globals.
 */
final class PluginRegistrationContext
{
    /** @var array<string, ResourceDefinition> */
    private array $resources = [];

    /** @var array<string, PageDefinition> */
    private array $pages = [];

    /** @var array<string, WidgetDefinition> */
    private array $widgets = [];

    /** @var array<string, Closure> */
    private array $hooks = [];

    /** @var array<string, string> */
    private array $componentOverrides = [];

    public function addResource(ResourceDefinition $resource): self
    {
        if (isset($this->resources[$resource->slug])) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Plugin resource collision on slug: {$resource->slug}");
        }
        $this->resources[$resource->slug] = $resource;

        return $this;
    }

    public function addPage(PageDefinition $page): self
    {
        if (isset($this->pages[$page->slug])) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Plugin page collision on slug: {$page->slug}");
        }
        $this->pages[$page->slug] = $page;

        return $this;
    }

    public function addWidget(WidgetDefinition $widget): self
    {
        if (isset($this->widgets[$widget->id])) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Plugin widget collision on ID: {$widget->id}");
        }
        $this->widgets[$widget->id] = $widget;

        return $this;
    }

    public function addHook(string $name, Closure $hook): self
    {
        if (isset($this->hooks[$name])) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Duplicate plugin hook registration within same plugin: {$name}");
        }
        $this->hooks[$name] = $hook;

        return $this;
    }

    public function overrideComponent(string $key, string $adapterComponentId): self
    {
        if (isset($this->componentOverrides[$key])) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Component override collision on key: {$key}");
        }
        $this->componentOverrides[$key] = $adapterComponentId;

        return $this;
    }

    /**
     * @return array<string, Closure>
     */
    public function hooks(): array
    {
        return $this->hooks;
    }

    /**
     * @return array<string, ResourceDefinition>
     */
    public function resources(): array
    {
        return $this->resources;
    }

    /**
     * @return array<string, PageDefinition>
     */
    public function pages(): array
    {
        return $this->pages;
    }

    /**
     * @return array<string, WidgetDefinition>
     */
    public function widgets(): array
    {
        return $this->widgets;
    }

    /**
     * @return array<string, string>
     */
    public function componentOverrides(): array
    {
        return $this->componentOverrides;
    }

    public function applyToPanel(PanelDefinition $base): PanelDefinition
    {
        $resources = $base->resources;
        foreach ($this->resources as $slug => $res) {
            if (isset($resources[$slug])) {
                throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Panel '{$base->id}' resource collision on '{$slug}'.");
            }
            $resources[$slug] = $res;
        }

        $pages = $base->pages;
        $existingPageSlugs = array_map(static fn (PageDefinition $p): string => $p->slug, $pages);
        foreach ($this->pages as $slug => $page) {
            if (in_array($slug, $existingPageSlugs, true)) {
                throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Panel '{$base->id}' page collision on '{$slug}'.");
            }
            $pages[] = $page;
        }

        $widgets = $base->widgets;
        foreach ($this->widgets as $wid => $w) {
            $widgets[] = $w;
        }

        return new PanelDefinition(
            id: $base->id,
            brandName: $base->brandName,
            routePrefix: $base->routePrefix,
            schemaDefinitionVersion: $base->schemaDefinitionVersion,
            resources: $resources,
            requiredCapabilities: $base->requiredCapabilities,
            allowedOrigins: $base->allowedOrigins,
            pages: $pages,
            navigationGroups: $base->navigationGroups,
            clusters: $base->clusters,
            colors: $base->colors,
            tenancyRequired: $base->tenancyRequired,
            widgets: $widgets,
            plugins: $base->plugins,
        );
    }
}
