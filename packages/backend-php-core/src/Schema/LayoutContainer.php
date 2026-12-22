<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

/**
 * Unified schema layout & container node (Section, Tabs, Tab, Wizard, Step, Grid, Fieldset, Split) (PS-SCHEMAS-002).
 */
final readonly class LayoutContainer
{
    /**
     * @param  list<FieldDefinition|LayoutContainer>  $children
     * @param  array<string, mixed>|null  $visibleWhenAst
     * @param  array<string, mixed>|null  $disabledWhenAst
     */
    public function __construct(
        public string $id,
        public string $kind, // 'section' | 'tabs' | 'tab' | 'wizard' | 'step' | 'grid' | 'fieldset' | 'split'
        public ?string $label = null,
        public int $columns = 1,
        public bool $collapsible = false,
        public bool $collapsed = false,
        public array $children = [],
        public ?array $visibleWhenAst = null,
        public ?array $disabledWhenAst = null,
    ) {}

    /**
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        return [
            'id' => $this->id,
            'kind' => $this->kind,
            'label' => $this->label,
            'columns' => $this->columns,
            'collapsible' => $this->collapsible,
            'collapsed' => $this->collapsed,
            'visible_when' => $this->visibleWhenAst,
            'disabled_when' => $this->disabledWhenAst,
            'children' => array_map(
                static fn (FieldDefinition|LayoutContainer $child): array => $child instanceof LayoutContainer
                    ? $child->toArray()
                    : ['kind' => 'field', 'name' => $child->name, 'type' => $child->type],
                $this->children,
            ),
        ];
    }
}
