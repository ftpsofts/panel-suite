<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Multi-panel registry enforcing strict panel ID isolation and explicit missing-default failure (PS-PANELS-001).
 */
final class PanelRegistry
{
    /** @var array<string, PanelDefinition> */
    private array $panels = [];

    private ?string $defaultPanelId = null;

    public function register(PanelDefinition $panel, bool $default = false): self
    {
        if (isset($this->panels[$panel->id])) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Duplicate panel registration: {$panel->id}");
        }
        $this->panels[$panel->id] = $panel;
        if ($default) {
            $this->defaultPanelId = $panel->id;
        }

        return $this;
    }

    public function get(string $panelId): PanelDefinition
    {
        if (! isset($this->panels[$panelId])) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown panel: {$panelId}");
        }

        return $this->panels[$panelId];
    }

    public function defaultPanel(): PanelDefinition
    {
        if ($this->defaultPanelId === null || ! isset($this->panels[$this->defaultPanelId])) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, 'No default panel configured.');
        }

        return $this->panels[$this->defaultPanelId];
    }

    /**
     * @return list<string>
     */
    public function ids(): array
    {
        return array_keys($this->panels);
    }
}
