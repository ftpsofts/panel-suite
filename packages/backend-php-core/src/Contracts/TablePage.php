<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

final readonly class TablePage
{
    /**
     * @param  list<array<string, mixed>>  $rows
     */
    public function __construct(
        public array $rows,
        public int $total,
        public int $page,
        public int $perPage,
    ) {}
}
