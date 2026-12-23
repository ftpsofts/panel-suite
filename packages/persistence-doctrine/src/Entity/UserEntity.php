<?php

declare(strict_types=1);

namespace PanelSuite\Persistence\Doctrine\Entity;

use Doctrine\ORM\Mapping as ORM;

#[ORM\Entity]
#[ORM\Table(name: 'users')]
class UserEntity
{
    #[ORM\Id]
    #[ORM\Column(type: 'string', length: 128)]
    public string $id;

    #[ORM\Column(type: 'string', length: 255, unique: true)]
    public string $email;

    #[ORM\Column(type: 'string', length: 255)]
    public string $name;

    #[ORM\Column(type: 'string', length: 32)]
    public string $locale = 'en-US';

    #[ORM\Column(type: 'string', length: 64)]
    public string $timezone = 'America/New_York';

    #[ORM\Column(name: 'app_mfa_enabled', type: 'boolean')]
    public bool $appMfaEnabled = false;

    #[ORM\Column(name: 'created_at', type: 'string', length: 64)]
    public string $createdAt;
}
