<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

final readonly class PanelInstance
{
    /**
     * @param  array<string, mixed>  $state
     * @param  array<string, mixed>  $lastSnapshot
     */
    public function __construct(
        public string $instanceId,
        public string $panelId,
        public ?string $tenantId,
        public string $principalId,
        public ?string $sessionId,
        public string $routeId,
        public string $schemaDefinitionVersion,
        public int $revision,
        public array $state,
        public array $lastSnapshot,
        public int $expiresAtEpochMs,
    ) {}
}
