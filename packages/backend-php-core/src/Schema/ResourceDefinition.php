<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use Closure;
use PanelSuite\Core\Contracts\RequestContext;

final readonly class ResourceDefinition
{
    /**
     * @param  list<FieldDefinition>  $fields
     * @param  list<ColumnDefinition>  $columns
     * @param  list<ActionDefinition>  $actions
     * @param  list<string>  $searchableColumns
     * @param  list<string>  $sortableColumns
     * @param  list<string>  $requiredCapabilities
     * @param  (Closure(array<string, mixed>, RequestContext, string): array<string, mixed>)|null  $mutateBeforePersist
     * @param  (Closure(RequestContext): (string|int|null))|null  $navigationBadge
     * @param  list<array<string, mixed>>  $relationManagers
     * @param  list<ActionDefinition>  $bulkActions
     * @param  list<array<string, mixed>>  $filters
     * @param  list<array<string, mixed>>  $summaries
     * @param  list<LayoutContainer|array<string, mixed>>  $layout
     * @param  (Closure(array<string, mixed>, RequestContext, \PanelSuite\Core\Contracts\PersistencePort): array<string, mixed>)|null  $hydrateRecord
     * @param  list<string>  $allowedConstraints
     * @param  array<string, mixed>|null  $joinRelation
     */
    public function __construct(
        public string $slug,
        public string $label,
        public string $pluralLabel,
        public string $table,
        public array $fields,
        public array $columns,
        public array $actions = [],
        public array $searchableColumns = [],
        public array $sortableColumns = ['id'],
        public array $requiredCapabilities = [],
        public ?Closure $mutateBeforePersist = null,
        public ?string $navigationGroup = null,
        public ?string $cluster = null,
        public int $navigationSort = 0,
        public ?Closure $navigationBadge = null,
        public bool $softDeletes = false,
        public ?string $parentResource = null,
        public ?string $parentForeignKey = null,
        public array $relationManagers = [],
        public array $bulkActions = [],
        public array $filters = [],
        public array $summaries = [],
        public array $layout = [],
        public ?Closure $hydrateRecord = null,
        public array $allowedConstraints = [],
        public ?array $joinRelation = null,
        public ?string $emptyStateHeading = null,
        public ?string $emptyStateDescription = null,
    ) {}

    /**
     * @return list<string>
     */
    public function writableFieldNames(): array
    {
        $names = [];
        foreach ($this->fields as $f) {
            if ($f->writable && ! $f->readonly) {
                $names[] = $f->name;
            }
        }

        return $names;
    }

    public function findField(string $name): ?FieldDefinition
    {
        foreach ($this->fields as $f) {
            if ($f->name === $name) {
                return $f;
            }
        }

        return null;
    }

    public function findAction(string $name): ?ActionDefinition
    {
        foreach ($this->actions as $a) {
            if ($a->name === $name) {
                return $a;
            }
        }

        return null;
    }

    public function findBulkAction(string $name): ?ActionDefinition
    {
        foreach ($this->bulkActions as $a) {
            if ($a->name === $name) {
                return $a;
            }
        }

        return null;
    }
}
