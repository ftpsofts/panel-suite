<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use Closure;

final readonly class FieldDefinition
{
    /**
     * @param  list<string>  $rules
     * @param  array<string, string>|null  $options
     * @param  array<string, mixed>|null  $visibleWhenAst
     * @param  (Closure(mixed, Get, Set): void)|null  $afterStateUpdated
     * @param  list<FieldDefinition>  $schema
     * @param  array<string, list<FieldDefinition>>  $blocks
     * @param  (Closure(array<string, mixed>, mixed): array<string, mixed>)|null  $ancestorMutate
     * @param  array<string, mixed>|null  $disabledWhenAst
     * @param  array<string, mixed>|null  $requiredWhenAst
     */
    public function __construct(
        public string $name,
        public string $label,
        public string $type = 'text', // 'text' | 'email' | 'decimal' | 'select' | 'date' | 'textarea' | 'checkbox' | 'repeater' | 'builder' | 'richtext' | 'upload'
        public bool $required = false,
        public bool $writable = true,
        public bool $readonly = false,
        public bool $live = false,
        public bool $masked = false,
        public mixed $default = null,
        public ?array $options = null,
        public ?string $optionsResource = null,
        public string $optionsLabelColumn = 'name',
        public array $rules = [],
        public ?array $visibleWhenAst = null,
        public ?Closure $afterStateUpdated = null,
        public ?string $helperText = null,
        public string $formatKind = 'text',
        public ?string $component = null,
        public array $schema = [],
        public array $blocks = [],
        public ?Closure $ancestorMutate = null,
        public ?array $disabledWhenAst = null,
        public ?array $requiredWhenAst = null,
        public bool $dehydrated = true,
        public int $minItems = 0,
        public ?int $maxItems = null,
    ) {}
}
