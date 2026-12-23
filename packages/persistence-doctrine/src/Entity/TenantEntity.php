<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Doctrine\Entity;

use Doctrine\ORM\Mapping as ORM;

#[ORM\Entity]
#[ORM\Table(name: 'tenants')]
class TenantEntity
{
    #[ORM\Id]
    #[ORM\Column(type: 'string', length: 128)]
    public string $id;

    #[ORM\Column(type: 'string', length: 128, unique: true)]
    public string $slug;

    #[ORM\Column(type: 'string', length: 255)]
    public string $name;

    #[ORM\Column(name: 'default_currency', type: 'string', length: 16)]
    public string $defaultCurrency = 'USD';

    #[ORM\Column(name: 'default_timezone', type: 'string', length: 64)]
    public string $defaultTimezone = 'UTC';

    #[ORM\Column(name: 'created_at', type: 'string', length: 64)]
    public string $createdAt;
}
