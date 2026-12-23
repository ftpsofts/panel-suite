<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Pdo;

use PanelSuite\Core\Contracts\PanelInstance;
use PanelSuite\Core\Contracts\StateStorePort;
use PDO;
use Throwable;

final readonly class PdoStateStore implements StateStorePort
{
    public function __construct(private PDO $pdo) {}

    public function load(string $instanceId): ?PanelInstance
    {
        $stmt = $this->pdo->prepare('SELECT * FROM ps_panel_instances WHERE instance_id = ? LIMIT 1');
        $stmt->execute([$instanceId]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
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
        $stmt = $this->pdo->prepare(
            'INSERT INTO ps_panel_instances (instance_id, panel_id, tenant_id, principal_id, session_id, route_id, schema_definition_version, revision, state_json, last_snapshot_json, expires_at_epoch_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        );
        $stmt->execute([
            $instance->instanceId,
            $instance->panelId,
            $instance->tenantId,
            $instance->principalId,
            $instance->sessionId,
            $instance->routeId,
            $instance->schemaDefinitionVersion,
            $instance->revision,
            json_encode($instance->state, JSON_THROW_ON_ERROR),
            json_encode($instance->lastSnapshot, JSON_THROW_ON_ERROR),
            $instance->expiresAtEpochMs,
        ]);
    }

    public function compareAndSwap(string $instanceId, int $expectedRevision, PanelInstance $next): bool
    {
        $stmt = $this->pdo->prepare(
            'UPDATE ps_panel_instances SET route_id = ?, schema_definition_version = ?, revision = ?, state_json = ?, last_snapshot_json = ?, expires_at_epoch_ms = ? WHERE instance_id = ? AND revision = ?',
        );
        $stmt->execute([
            $next->routeId,
            $next->schemaDefinitionVersion,
            $next->revision,
            json_encode($next->state, JSON_THROW_ON_ERROR),
            json_encode($next->lastSnapshot, JSON_THROW_ON_ERROR),
            $next->expiresAtEpochMs,
            $instanceId,
            $expectedRevision,
        ]);

        return $stmt->rowCount() === 1;
    }

    public function delete(string $instanceId): void
    {
        $this->pdo->prepare('DELETE FROM ps_panel_instances WHERE instance_id = ?')->execute([$instanceId]);
    }

    public function healthCheck(): bool
    {
        try {
            return $this->pdo->query('SELECT 1') !== false;
        } catch (Throwable) {
            return false;
        }
    }
}
