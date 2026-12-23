<?php

declare(strict_types=1);

namespace PanelSuite\Core\Plugins;

use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Validated plugin/driver manifest DTO matching protocol/schemas/plugin-manifest.schema.json (PS-DX-001).
 */
final readonly class PluginManifest
{
    public const array ALLOWED_KINDS = [
        'panel-plugin',
        'persistence-adapter',
        'state-adapter',
        'ui-pack',
        'framework-adapter',
    ];

    /**
     * @param  array<string, string>  $entryPoints
     * @param  array<string, string>  $dependencies
     * @param  array<string, string>  $peerDependencies
     * @param  list<array{id: string, reversible: bool}>  $migrations
     */
    public function __construct(
        public string $id,
        public string $version,
        public string $kind,
        public string $license,
        public string $panelSuiteRange,
        public string $protocolRange,
        public array $entryPoints,
        public array $dependencies = [],
        public array $peerDependencies = [],
        public array $migrations = [],
    ) {
        if (! preg_match('/^[a-z0-9@][a-z0-9._\/@-]{1,127}$/', $this->id)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Invalid plugin ID format: {$this->id}");
        }
        SemVer::parse($this->version);
        if (! in_array($this->kind, self::ALLOWED_KINDS, true)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Invalid plugin kind: {$this->kind}");
        }
        if ($this->entryPoints === []) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Plugin '{$this->id}' must declare at least one entry point.");
        }
    }

    /**
     * @param  array<string, mixed>  $raw
     */
    public static function fromArray(array $raw): self
    {
        if (($raw['schema_version'] ?? null) !== '1.0.0') {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Plugin manifest schema_version must be 1.0.0.');
        }

        $entryPoints = [];
        foreach ((array) ($raw['entry_points'] ?? []) as $k => $v) {
            $entryPoints[(string) $k] = (string) $v;
        }
        $deps = [];
        foreach ((array) ($raw['dependencies'] ?? []) as $k => $v) {
            $deps[(string) $k] = (string) $v;
        }
        $peers = [];
        foreach ((array) ($raw['peer_dependencies'] ?? []) as $k => $v) {
            $peers[(string) $k] = (string) $v;
        }
        $migrations = [];
        foreach ((array) ($raw['migrations'] ?? []) as $mig) {
            $m = (array) $mig;
            $migrations[] = [
                'id' => (string) ($m['id'] ?? ''),
                'reversible' => (bool) ($m['reversible'] ?? false),
            ];
        }

        return new self(
            id: (string) ($raw['id'] ?? ''),
            version: (string) ($raw['version'] ?? ''),
            kind: (string) ($raw['kind'] ?? ''),
            license: (string) ($raw['license'] ?? ''),
            panelSuiteRange: (string) ($raw['panel_suite_range'] ?? ''),
            protocolRange: (string) ($raw['protocol_range'] ?? ''),
            entryPoints: $entryPoints,
            dependencies: $deps,
            peerDependencies: $peers,
            migrations: $migrations,
        );
    }
}
