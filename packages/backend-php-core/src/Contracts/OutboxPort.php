<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

/**
 * Transactional outbox port for durable post-commit domain/notification effect delivery (ADR-0003).
 */
interface OutboxPort
{
    /**
     * Enqueue an outbox record inside the active domain transaction.
     *
     * @param  array<string, mixed>  $payload
     */
    public function enqueue(RequestContext $ctx, string $effectId, string $topic, array $payload): void;

    /**
     * @return list<array<string, mixed>>
     */
    public function pending(?string $tenantId = null, int $limit = 100): array;

    public function markDispatched(string $effectId): bool;
}
