<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

interface StateStorePort
{
    public function load(string $instanceId): ?PanelInstance;

    public function create(PanelInstance $instance): void;

    /**
     * Atomic compare-and-swap by expectedRevision (ADR-0001 / ADR-0003).
     */
    public function compareAndSwap(
        string $instanceId,
        int $expectedRevision,
        PanelInstance $next,
    ): bool;

    public function delete(string $instanceId): void;

    public function healthCheck(): bool;
}
