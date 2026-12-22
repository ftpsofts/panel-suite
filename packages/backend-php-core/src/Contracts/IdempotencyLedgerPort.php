<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

interface IdempotencyLedgerPort
{
    public function acquireOrReplay(
        string $scopeKey,
        string $idempotencyKey,
        string $payloadHash,
        int $ttlSeconds = 86400,
    ): IdempotencyLookup;

    /**
     * @param  array<string, mixed>  $outcome
     */
    public function commitOutcome(
        string $scopeKey,
        string $idempotencyKey,
        int $domainRevision,
        array $outcome,
    ): void;
}
