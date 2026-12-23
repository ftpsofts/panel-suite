<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Doctrine;

use Doctrine\ORM\EntityManagerInterface;
use PanelSuite\Core\Contracts\PanelInstance;
use PanelSuite\Core\Contracts\StateStorePort;
use PanelSuite\Persistence\Doctrine\Entity\PanelInstanceEntity;
use Throwable;

/**
 * Doctrine ORM backed StateStorePort with atomic revision CAS (ADR-0001 / ADR-0003).
 */
final readonly class DoctrineStateStore implements StateStorePort
{
    public function __construct(private EntityManagerInterface $em) {}

    public function load(string $instanceId): ?PanelInstance
    {
        $row = $this->em->getConnection()->fetchAssociative(
            'SELECT * FROM ps_panel_instances WHERE instance_id = ? LIMIT 1',
            [$instanceId],
        );
        if ($row === false) {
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
        $entity = new PanelInstanceEntity;
        $entity->instanceId = $instance->instanceId;
        $entity->panelId = $instance->panelId;
        $entity->tenantId = $instance->tenantId;
        $entity->principalId = $instance->principalId;
        $entity->sessionId = $instance->sessionId;
        $entity->routeId = $instance->routeId;
        $entity->schemaDefinitionVersion = $instance->schemaDefinitionVersion;
        $entity->revision = $instance->revision;
        $entity->stateJson = json_encode($instance->state, JSON_THROW_ON_ERROR);
        $entity->lastSnapshotJson = json_encode($instance->lastSnapshot, JSON_THROW_ON_ERROR);
        $entity->expiresAtEpochMs = $instance->expiresAtEpochMs;
        $this->em->persist($entity);
        $this->em->flush();
    }

    public function compareAndSwap(string $instanceId, int $expectedRevision, PanelInstance $next): bool
    {
        $affected = $this->em->getConnection()->executeStatement(
            'UPDATE ps_panel_instances SET route_id = ?, schema_definition_version = ?, revision = ?, state_json = ?, last_snapshot_json = ?, expires_at_epoch_ms = ? WHERE instance_id = ? AND revision = ?',
            [
                $next->routeId,
                $next->schemaDefinitionVersion,
                $next->revision,
                json_encode($next->state, JSON_THROW_ON_ERROR),
                json_encode($next->lastSnapshot, JSON_THROW_ON_ERROR),
                $next->expiresAtEpochMs,
                $instanceId,
                $expectedRevision,
            ],
        );

        return $affected === 1;
    }

    public function delete(string $instanceId): void
    {
        $this->em->getConnection()->executeStatement(
            'DELETE FROM ps_panel_instances WHERE instance_id = ?',
            [$instanceId],
        );
    }

    public function healthCheck(): bool
    {
        try {
            $this->em->getConnection()->fetchOne('SELECT 1');

            return true;
        } catch (Throwable) {
            return false;
        }
    }
}
