<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

/**
 * Ordered structural mutation journal recorded during schema callbacks (ADR-0001).
 * Tracks removed node IDs so deleted targets never receive subsequent callbacks.
 */
final class MutationJournal
{
    /** @var list<array{op: string, node_id: string, meta?: array<string, mixed>}> */
    private array $entries = [];

    /** @var array<string, true> */
    private array $removedPrefixes = [];

    /**
     * @param  array<string, mixed>  $meta
     */
    public function record(string $op, string $nodeId, array $meta = []): void
    {
        $this->entries[] = ['op' => $op, 'node_id' => $nodeId, 'meta' => $meta];
        if ($op === 'delete') {
            $this->removedPrefixes[$nodeId] = true;
        }
    }

    public function isRemoved(string $nodeId): bool
    {
        foreach (array_keys($this->removedPrefixes) as $prefix) {
            if ($nodeId === $prefix || str_starts_with($nodeId, $prefix . '/') || str_starts_with($nodeId, $prefix . '#')) {
                return true;
            }
        }

        return false;
    }

    /**
     * @return list<array{op: string, node_id: string, meta?: array<string, mixed>}>
     */
    public function entries(): array
    {
        return $this->entries;
    }
}
