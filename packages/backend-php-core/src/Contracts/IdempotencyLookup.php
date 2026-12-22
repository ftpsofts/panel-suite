<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

final readonly class IdempotencyLookup
{
    /**
     * @param  array<string, mixed>|null  $outcome
     */
    public function __construct(
        public string $status, // 'reserved' | 'committed' | 'payload_mismatch'
        public ?array $outcome = null,
        public int $domainRevision = 0,
    ) {}
}
