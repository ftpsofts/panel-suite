<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use Closure;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Deterministic multi-level nested repeater & builder state engine (ADR-0001, PS-FORMS-002).
 * Addresses every item by opaque server-issued key, NEVER positional array indices.
 */
final class RepeaterStateEngine
{
    private int $seq = 0;

    /** @param  Closure(int): string|null  $idGenerator */
    public function __construct(private readonly ?Closure $idGenerator = null) {}

    public function nextItemId(): string
    {
        $this->seq++;
        if ($this->idGenerator !== null) {
            return ($this->idGenerator)($this->seq);
        }

        return sprintf('item-%04x-%s', $this->seq, bin2hex(random_bytes(6)));
    }

    /**
     * Hydrates a positional list into an ordered map keyed by stable opaque item_ids.
     *
     * @param  list<array<string, mixed>>  $rows
     * @return array<string, array<string, mixed>>
     */
    public function hydrate(array $rows, int $depth = 0): array
    {
        if ($depth > 5) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Repeater nesting exceeds maximum depth.');
        }

        $out = [];
        foreach ($rows as $row) {
            $id = isset($row['id']) && is_string($row['id']) && $row['id'] !== ''
                ? $row['id']
                : $this->nextItemId();
            if (isset($out[$id])) {
                throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, "Duplicate repeater item_id rejected: {$id}");
            }
            $out[$id] = $row;
        }

        return $out;
    }

    /**
     * Dehydrates back to a sequential list preserving exact current item order.
     *
     * @param  array<string, array<string, mixed>>  $keyed
     * @return list<array<string, mixed>>
     */
    public function dehydrate(array $keyed): array
    {
        return array_values($keyed);
    }

    /**
     * @param  array<string, array<string, mixed>>  $items
     * @param  array<string, mixed>  $defaultItem
     * @return array{items: array<string, array<string, mixed>>, new_key: string}
     */
    public function add(array $items, array $defaultItem = [], ?string $afterKey = null): array
    {
        $newKey = $this->nextItemId();
        $newItem = array_merge($defaultItem, ['id' => $newKey]);

        if ($afterKey === null) {
            $items[$newKey] = $newItem;

            return ['items' => $items, 'new_key' => $newKey];
        }

        if (! array_key_exists($afterKey, $items)) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Target repeater item '{$afterKey}' not found.");
        }

        $rebuilt = [];
        foreach ($items as $k => $v) {
            $rebuilt[$k] = $v;
            if ((string) $k === $afterKey) {
                $rebuilt[$newKey] = $newItem;
            }
        }

        return ['items' => $rebuilt, 'new_key' => $newKey];
    }

    /**
     * @param  array<string, array<string, mixed>>  $items
     * @return array{items: array<string, array<string, mixed>>, new_key: string}
     */
    public function cloneItem(array $items, string $sourceKey): array
    {
        if (! array_key_exists($sourceKey, $items)) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Target repeater item '{$sourceKey}' not found.");
        }
        $newKey = $this->nextItemId();
        $copy = $items[$sourceKey];
        $copy['id'] = $newKey;
        $items[$newKey] = $copy;

        return ['items' => $items, 'new_key' => $newKey];
    }

    /**
     * @param  array<string, array<string, mixed>>  $items
     * @return array<string, array<string, mixed>>
     */
    public function delete(array $items, string $itemKey, MutationJournal $journal, string $containerPath): array
    {
        if (! array_key_exists($itemKey, $items)) {
            throw new ProtocolException(ErrorCode::NOT_FOUND, "Repeater item '{$itemKey}' not found.");
        }
        unset($items[$itemKey]);
        $journal->record('delete', $containerPath . '#' . NodeId::sanitizeSegment($itemKey));

        return $items;
    }

    /**
     * @param  array<string, array<string, mixed>>  $items
     * @param  list<string>  $orderedKeys
     * @return array<string, array<string, mixed>>
     */
    public function reorder(array $items, array $orderedKeys): array
    {
        if (count($orderedKeys) !== count($items) || count(array_unique($orderedKeys)) !== count($orderedKeys)) {
            throw new ProtocolException(ErrorCode::INVALID_PAYLOAD, 'Reorder keys must be unique and match current item keys.');
        }
        $reordered = [];
        foreach ($orderedKeys as $key) {
            if (! array_key_exists($key, $items)) {
                throw new ProtocolException(ErrorCode::NOT_FOUND, "Unknown repeater key in reorder: {$key}");
            }
            $reordered[$key] = $items[$key];
        }

        return $reordered;
    }
}
