<?php

declare(strict_types=1);

namespace PanelSuite\Core\Plugins;

use Closure;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\PanelDefinition;

/**
 * Deterministic topological plugin & lifecycle extension hook registry (PS-DX-001).
 */
final class ExtensionHookRegistry
{
    public const string CORE_VERSION = '0.1.0';

    /** @var array<string, array{id: string, manifest?: PluginManifest, contract?: PanelPluginContract, dependencies: list<string>, hooks: array<string, Closure>}> */
    private array $plugins = [];

    private readonly PluginRegistrationContext $registrationContext;

    public function __construct(
        private readonly string $coreVersion = self::CORE_VERSION,
        private readonly string $protocolVersion = PanelDispatcher::PROTOCOL_VERSION,
    ) {
        $this->registrationContext = new PluginRegistrationContext;
    }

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

    public function registerContract(PanelPluginContract $plugin): self
    {
        $manifest = $plugin->manifest();
        if (isset($this->plugins[$manifest->id])) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Duplicate plugin ID: {$manifest->id}");
        }
        if (! SemVer::satisfies($this->coreVersion, $manifest->panelSuiteRange)) {
            throw new ProtocolException(
                ErrorCode::VALIDATION_FAILED,
                "Plugin '{$manifest->id}@{$manifest->version}' requires panel_suite '{$manifest->panelSuiteRange}', running '{$this->coreVersion}'.",
            );
        }
        if (! SemVer::satisfies($this->protocolVersion, $manifest->protocolRange)) {
            throw new ProtocolException(
                ErrorCode::VALIDATION_FAILED,
                "Plugin '{$manifest->id}@{$manifest->version}' requires protocol '{$manifest->protocolRange}', running '{$this->protocolVersion}'.",
            );
        }

        $localCtx = new PluginRegistrationContext;
        $plugin->register($localCtx);
        foreach ($localCtx->resources() as $res) {
            $this->registrationContext->addResource($res);
        }
        foreach ($localCtx->pages() as $page) {
            $this->registrationContext->addPage($page);
        }
        foreach ($localCtx->widgets() as $widget) {
            $this->registrationContext->addWidget($widget);
        }
        foreach ($localCtx->componentOverrides() as $k => $v) {
            $this->registrationContext->overrideComponent($k, $v);
        }

        $this->plugins[$manifest->id] = [
            'id' => $manifest->id,
            'manifest' => $manifest,
            'contract' => $plugin,
            'dependencies' => array_keys($manifest->dependencies),
            'hooks' => $localCtx->hooks(),
        ];

        return $this;
    }

    /**
     * Validate dependency SemVer constraints alongside topological ordering.
     *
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
            $manifest = $plugin['manifest'] ?? null;
            foreach ($plugin['dependencies'] as $dep) {
                if (! isset($this->plugins[$dep])) {
                    throw new ProtocolException(ErrorCode::NOT_FOUND, "Plugin '{$id}' depends on missing plugin '{$dep}'.");
                }
                if ($manifest !== null && isset($manifest->dependencies[$dep]) && isset($this->plugins[$dep]['manifest'])) {
                    $depVer = $this->plugins[$dep]['manifest']->version;
                    $depRange = $manifest->dependencies[$dep];
                    if (! SemVer::satisfies($depVer, $depRange)) {
                        throw new ProtocolException(
                            ErrorCode::VALIDATION_FAILED,
                            "Plugin '{$id}' requires '{$dep}:{$depRange}', found '{$depVer}'.",
                        );
                    }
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

    public function applyToPanel(PanelDefinition $panel): PanelDefinition
    {
        $this->resolvedOrder();

        return $this->registrationContext->applyToPanel($panel);
    }

    /**
     * @return array<string, string>
     */
    public function componentOverrides(): array
    {
        return $this->registrationContext->componentOverrides();
    }

    public function teardownAll(): void
    {
        $order = array_reverse($this->resolvedOrder());
        foreach ($order as $id) {
            $contract = $this->plugins[$id]['contract'] ?? null;
            if ($contract !== null) {
                $contract->teardown();
            }
        }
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
