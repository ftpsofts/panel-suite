<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

/**
 * Programmatic state setter utility matching Filament Set semantics (ADR-0001):
 * $shouldCallUpdatedHooks defaults to false so programmatic Set does NOT
 * recursively trigger afterStateUpdated unless explicitly requested.
 */
final class Set
{
    /** @var list<array{field: string, value: mixed, triggerHooks: bool}> */
    private array $mutations = [];

    /**
     * @param  array<string, mixed>  $state
     */
    public function __construct(private array &$state) {}

    public function __invoke(string $field, mixed $value, bool $shouldCallUpdatedHooks = false): mixed
    {
        $this->state[$field] = $value;
        $this->mutations[] = [
            'field' => $field,
            'value' => $value,
            'triggerHooks' => $shouldCallUpdatedHooks,
        ];

        return $value;
    }

    /**
     * @return list<array{field: string, value: mixed, triggerHooks: bool}>
     */
    public function drainMutations(): array
    {
        $out = $this->mutations;
        $this->mutations = [];

        return $out;
    }
}
