<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Doctrine\Entity;

use Doctrine\ORM\Mapping as ORM;

#[ORM\Entity]
#[ORM\Table(name: 'memberships')]
class MembershipEntity
{
    #[ORM\Id]
    #[ORM\Column(type: 'string', length: 128)]
    public string $id;

    #[ORM\Column(name: 'tenant_id', type: 'string', length: 128)]
    public string $tenantId;

    #[ORM\Column(name: 'user_id', type: 'string', length: 128)]
    public string $userId;

    #[ORM\Column(type: 'string', length: 64)]
    public string $role;

    #[ORM\Column(name: 'created_at', type: 'string', length: 64)]
    public string $createdAt;
}
