<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

/**
 * Optional port for resolving tenants and attachments/notifications across tenant boundaries cleanly.
 */
interface TenantDirectoryPort
{
    public function findTenantBySlug(string $slug): ?TenantContext;

    public function findTenantById(string $id): ?TenantContext;
}
