<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

final readonly class LockLease
{
    public function __construct(
        public string $resourceKey,
        public string $ownerToken,
        public int $fencingToken,
        public int $expiresAtEpochMs,
    ) {}
}
