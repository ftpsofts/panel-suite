<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

final readonly class TenantContext
{
    public function __construct(
        public string $id,
        public string $slug,
        public string $name,
        public string $defaultCurrency = 'USD',
        public string $defaultTimezone = 'UTC',
    ) {}
}
