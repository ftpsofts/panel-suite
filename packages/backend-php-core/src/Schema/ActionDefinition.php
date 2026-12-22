<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use Closure;
use PanelSuite\Core\Contracts\RequestContext;

final readonly class ActionDefinition
{
    /**
     * @param  (Closure(array<string, mixed>, mixed): array<string, mixed>)|null  $handler
     * @param  list<FieldDefinition>  $formSchema
     * @param  list<array{id: string, label: string, fields: list<FieldDefinition>}>  $steps
     * @param  (Closure(array<string, mixed>, ?array<string, mixed>, RequestContext): array<string, mixed>)|null  $mountUsing
     * @param  (Closure(RequestContext, ?array<string, mixed>): bool)|null  $authorizeFn
     */
    public function __construct(
        public string $name,
        public string $label,
        public string $ability,
        public bool $requiresConfirmation = false,
        public bool $useTransaction = true,
        public ?Closure $handler = null,
        public string $modalType = 'dialog', // 'dialog' | 'confirmation' | 'slide-over' | 'wizard'
        public array $formSchema = [],
        public array $steps = [],
        public bool $authorizeIndividualRecords = true,
        public bool $deselectRecordsAfterCompletion = true,
        public bool $allowUrlMount = false,
        public ?Closure $mountUsing = null,
        public ?Closure $authorizeFn = null,
        public ?string $successTitle = null,
    ) {}
}
