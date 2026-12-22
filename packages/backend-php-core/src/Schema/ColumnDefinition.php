<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

final readonly class ColumnDefinition
{
    public function __construct(
        public string $name,
        public string $label,
        public string $formatKind = 'text', // 'text' | 'currency' | 'decimal' | 'date' | 'datetime' | 'badge' | 'boolean'
        public bool $sortable = false,
        public bool $searchable = false,
        public bool $masked = false,
    ) {}
}
