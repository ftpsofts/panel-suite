<?php

declare(strict_types=1);

namespace PanelSuite\State\Database;

use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\PanelInstance;
use PanelSuite\Core\Contracts\StateStorePort;
use Throwable;

/**
 * Database-backed StateStorePort with atomic compare-and-swap revisions (ADR-0001 / ADR-0003).
 */
final readonly class DatabaseStateStore implements StateStorePort
{
    public function __construct(
        private ConnectionInterface $db,
        private string $table = 'ps_panel_instances',
    ) {}

    public function load(string $instanceId): ?PanelInstance
    {
        $row = $this->db->table($this->table)->where('instance_id', '=', $instanceId)->first();
        if ($row === null) {
            return null;
        }
        $data = (array) $row;

        return new PanelInstance(
            instanceId: (string) $data['instance_id'],
            panelId: (string) $data['panel_id'],
            tenantId: $data['tenant_id'] !== null ? (string) $data['tenant_id'] : null,
            principalId: (string) $data['principal_id'],
            sessionId: $data['session_id'] !== null ? (string) $data['session_id'] : null,
            routeId: (string) $data['route_id'],
            schemaDefinitionVersion: (string) $data['schema_definition_version'],
            revision: (int) $data['revision'],
            state: json_decode((string) $data['state_json'], true, 512, JSON_THROW_ON_ERROR),
            lastSnapshot: json_decode((string) $data['last_snapshot_json'], true, 512, JSON_THROW_ON_ERROR),
            expiresAtEpochMs: (int) $data['expires_at_epoch_ms'],
        );
    }

    public function create(PanelInstance $instance): void
    {
        $this->db->table($this->table)->insert([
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
        $affected = $this->db->table($this->table)
            ->where('instance_id', '=', $instanceId)
            ->where('revision', '=', $expectedRevision)
            ->update([
                'route_id' => $next->routeId,
                'schema_definition_version' => $next->schemaDefinitionVersion,
                'revision' => $next->revision,
                'state_json' => json_encode($next->state, JSON_THROW_ON_ERROR),
                'last_snapshot_json' => json_encode($next->lastSnapshot, JSON_THROW_ON_ERROR),
                'expires_at_epoch_ms' => $next->expiresAtEpochMs,
            ]);

        return $affected === 1;
    }

    public function delete(string $instanceId): void
    {
        $this->db->table($this->table)->where('instance_id', '=', $instanceId)->delete();
    }

    public function healthCheck(): bool
    {
        try {
            $this->db->select('SELECT 1');

            return true;
        } catch (Throwable) {
            return false;
        }
    }
}
