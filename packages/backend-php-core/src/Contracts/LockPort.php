<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

interface LockPort
{
    public function acquire(string $resourceKey, string $ownerToken, int $ttlMs = 30_000): ?LockLease;

    public function release(string $resourceKey, string $ownerToken): bool;

    public function healthCheck(): bool;
}
