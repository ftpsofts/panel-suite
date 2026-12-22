<?php

declare(strict_types=1);

namespace PanelSuite\Core\Plugins;

use Closure;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Deterministic topological plugin & lifecycle extension hook registry (PS-DX-001).
 */
final class ExtensionHookRegistry
{
    /** @var array<string, array{id: string, dependencies: list<string>, hooks: array<string, Closure>}> */
    private array $plugins = [];

    /**
     * @param  list<string>  $dependencies
     * @param  array<string, Closure>  $hooks
     */
    public function registerPlugin(string $id, array $dependencies = [], array $hooks = []): self
    {
        if (isset($this->plugins[$id])) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Duplicate plugin ID: {$id}");
        }
        $this->plugins[$id] = [
            'id' => $id,
            'dependencies' => $dependencies,
            'hooks' => $hooks,
        ];

        return $this;
    }

    /**
     * @return list<string>
     */
    public function resolvedOrder(): array
    {
        $inDegree = [];
        $edges = [];
        foreach ($this->plugins as $id => $plugin) {
            $inDegree[$id] = 0;
            $edges[$id] = [];
        }
        foreach ($this->plugins as $id => $plugin) {
            foreach ($plugin['dependencies'] as $dep) {
                if (! isset($this->plugins[$dep])) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, "Plugin '{$id}' depends on missing plugin '{$dep}'.");
                }
                $edges[$dep][] = $id;
                $inDegree[$id]++;
            }
        }

        $queue = [];
        foreach ($inDegree as $id => $deg) {
            if ($deg === 0) {
                $queue[] = $id;
            }
        }
        sort($queue);

        $ordered = [];
        while ($queue !== []) {
            $curr = array_shift($queue);
            $ordered[] = $curr;
            foreach ($edges[$curr] as $next) {
                $inDegree[$next]--;
                if ($inDegree[$next] === 0) {
                    $queue[] = $next;
                    sort($queue);
                }
            }
        }

        if (count($ordered) !== count($this->plugins)) {
            throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Cyclic plugin dependency detected.');
        }

        return $ordered;
    }

    public function dispatchHook(string $hookName, mixed $payload): mixed
    {
        foreach ($this->resolvedOrder() as $pluginId) {
            $hook = $this->plugins[$pluginId]['hooks'][$hookName] ?? null;
            if ($hook !== null) {
                $payload = $hook($payload);
            }
        }

        return $payload;
    }
}
