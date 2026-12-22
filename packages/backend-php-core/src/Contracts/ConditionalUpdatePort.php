<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

/**
 * Optional persistence port for atomic conditional state transitions on tables without optimistic version counters.
 */
interface ConditionalUpdatePort
{
    /**
     * Atomically updates a scoped record only when all $expectedEquals columns match their expected values.
     *
     * @param  array<string, mixed>  $expectedEquals
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>|null
     */
    public function updateRecordConditional(
        RequestContext $ctx,
        string $resource,
        string $id,
        array $expectedEquals,
        array $data,
    ): ?array;
}
