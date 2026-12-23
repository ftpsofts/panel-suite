<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Doctrine\Entity;

use Doctrine\ORM\Mapping as ORM;

#[ORM\Entity]
#[ORM\Table(name: 'ps_panel_instances')]
class PanelInstanceEntity
{
    #[ORM\Id]
    #[ORM\Column(name: 'instance_id', type: 'string', length: 255)]
    public string $instanceId;

    #[ORM\Column(name: 'panel_id', type: 'string', length: 128)]
    public string $panelId;

    #[ORM\Column(name: 'tenant_id', type: 'string', length: 128, nullable: true)]
    public ?string $tenantId = null;

    #[ORM\Column(name: 'principal_id', type: 'string', length: 128)]
    public string $principalId;

    #[ORM\Column(name: 'session_id', type: 'string', length: 255, nullable: true)]
    public ?string $sessionId = null;

    #[ORM\Column(name: 'route_id', type: 'string', length: 255)]
    public string $routeId;

    #[ORM\Column(name: 'schema_definition_version', type: 'string', length: 64)]
    public string $schemaDefinitionVersion;

    #[ORM\Column(type: 'integer')]
    public int $revision;

    #[ORM\Column(name: 'state_json', type: 'text')]
    public string $stateJson;

    #[ORM\Column(name: 'last_snapshot_json', type: 'text')]
    public string $lastSnapshotJson;

    #[ORM\Column(name: 'expires_at_epoch_ms', type: 'bigint')]
    public string|int $expiresAtEpochMs;
}
