<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

/**
 * Immutable per-request execution context passed explicitly across all core boundaries (ADR-0002).
 * Never stored in static or global state.
 */
final readonly class RequestContext
{
    public function __construct(
        public string $correlationId,
        public string $panelId,
        public ?Principal $principal,
        public ?string $sessionId,
        public ?TenantContext $tenant,
        public string $locale = 'en-US',
        public string $timezone = 'UTC',
        public string $currency = 'USD',
        public int $deadlineUtcMs = 0,
        public string $trustedOrigin = 'http://localhost',
        public ClockPort $clock = new SystemClock,
    ) {}

    public function actorId(): string
    {
        return $this->principal->id ?? 'anonymous';
    }

    public function tenantId(): ?string
    {
        return $this->tenant?->id;
    }
}
