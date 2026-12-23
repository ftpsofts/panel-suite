<?php

declare(strict_types=1);

namespace PanelSuite\WordPress\State;

use PanelSuite\Core\Contracts\PanelInstance;
use PanelSuite\Core\Contracts\StateStorePort;
use Throwable;
use wpdb;

/**
 * WordPress $wpdb StateStorePort scoped per-blog prefix (`$wpdb->prefix . 'ps_panel_instances'`) (GPL-2.0-or-later).
 */
final readonly class WpdbStateStore implements StateStorePort
{
    public function __construct(private wpdb $wpdb) {}

    public function load(string $instanceId): ?PanelInstance
    {
        $table = $this->wpdb->prefix . 'ps_panel_instances';
        $row = $this->wpdb->get_row(
            (string) $this->wpdb->prepare("SELECT * FROM {$table} WHERE instance_id = %s LIMIT 1", [$instanceId]),
            ARRAY_A,
        );
        if (! is_array($row)) {
            return null;
        }

        return new PanelInstance(
            instanceId: (string) $row['instance_id'],
            panelId: (string) $row['panel_id'],
            tenantId: $row['tenant_id'] !== null ? (string) $row['tenant_id'] : null,
            principalId: (string) $row['principal_id'],
            sessionId: $row['session_id'] !== null ? (string) $row['session_id'] : null,
            routeId: (string) $row['route_id'],
            schemaDefinitionVersion: (string) $row['schema_definition_version'],
            revision: (int) $row['revision'],
            state: json_decode((string) $row['state_json'], true, 512, JSON_THROW_ON_ERROR),
            lastSnapshot: json_decode((string) $row['last_snapshot_json'], true, 512, JSON_THROW_ON_ERROR),
            expiresAtEpochMs: (int) $row['expires_at_epoch_ms'],
        );
    }

    public function create(PanelInstance $instance): void
    {
        $table = $this->wpdb->prefix . 'ps_panel_instances';
        $this->wpdb->insert($table, [
            'instance_id' => $instance->instanceId,
            'panel_id' => $instance->panelId,
            'tenant_id' => $instance->tenantId,
            'principal_id' => $instance->principalId,
            'session_id' => $instance->sessionId,
            'route_id' => $instance->routeId,
            'schema_definition_version' => $instance->schemaDefinitionVersion,
            'revision' => $instance->revision,
            'state_json' => json_encode($instance->state, JSON_THROW_ON_ERROR),
            'last_snapshot_json' => json_encode($instance->lastSnapshot, JSON_THROW_ON_ERROR),
            'expires_at_epoch_ms' => $instance->expiresAtEpochMs,
        ]);
    }

    public function compareAndSwap(string $instanceId, int $expectedRevision, PanelInstance $next): bool
    {
        $table = $this->wpdb->prefix . 'ps_panel_instances';
        $affected = $this->wpdb->update(
            $table,
            [
                'route_id' => $next->routeId,
                'schema_definition_version' => $next->schemaDefinitionVersion,
                'revision' => $next->revision,
                'state_json' => json_encode($next->state, JSON_THROW_ON_ERROR),
                'last_snapshot_json' => json_encode($next->lastSnapshot, JSON_THROW_ON_ERROR),
                'expires_at_epoch_ms' => $next->expiresAtEpochMs,
            ],
            [
                'instance_id' => $instanceId,
                'revision' => $expectedRevision,
            ],
        );

        return (int) $affected === 1;
    }

    public function delete(string $instanceId): void
    {
        $this->wpdb->delete($this->wpdb->prefix . 'ps_panel_instances', ['instance_id' => $instanceId]);
    }

    public function healthCheck(): bool
    {
        try {
            return (int) $this->wpdb->get_var('SELECT 1') === 1;
        } catch (Throwable) {
            return false;
        }
    }
}
