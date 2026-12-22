<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

final readonly class TableQuery
{
    /**
     * @param  list<string>  $searchableColumns
     * @param  list<string>  $sortableColumns
     * @param  array<string, mixed>  $filters
     * @param  array<string, mixed>|null  $queryBuilderAst
     * @param  list<string>  $allowedConstraints
     * @param  array<string, mixed>  $extraWhereEquals
     * @param  array<string, mixed>|null  $joinRelation
     */
    public function __construct(
        public string $search = '',
        public string $sort = 'id',
        public string $direction = 'asc',
        public int $page = 1,
        public int $perPage = 15,
        public array $searchableColumns = [],
        public array $sortableColumns = ['id'],
        public array $filters = [],
        public ?array $queryBuilderAst = null,
        public array $allowedConstraints = [],
        public ?string $groupBy = null,
        public array $extraWhereEquals = [],
        public ?array $joinRelation = null,
        public string $trashed = 'without',
    ) {}
}
