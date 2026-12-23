<?php

declare(strict_types=1);

namespace PanelSuite\Plugins\RbacUi;

use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Plugins\PanelPluginContract;
use PanelSuite\Core\Plugins\PluginManifest;
use PanelSuite\Core\Plugins\PluginRegistrationContext;
use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\PageDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Core\Schema\WidgetDefinition;

/**
 * Optional Role & Permission Management UI Extension Showcase (OQ-005).
 * Installs cleanly outside core with explicit PanelPluginContract lifecycle & teardown.
 */
final class RbacUiPlugin implements PanelPluginContract
{
    public const string COMPONENT_MATRIX_KEY = 'rbac:matrix';

    public bool $active = false;

    public function __construct(
        private readonly string $rolesResourceSlug = 'roles',
    ) {}

    public function manifest(): PluginManifest
    {
        return new PluginManifest(
            id: '@ftpsofts/panel-suite-plugin-rbac-ui',
            version: '0.1.0',
            kind: 'panel-plugin',
            license: 'MIT',
            panelSuiteRange: '^0.1.0',
            protocolRange: '^1.0.0',
            entryPoints: [
                'php' => './php/RbacUiPlugin.php',
                'node' => './dist/index.js',
            ],
            dependencies: [],
            peerDependencies: [
                '@ftpsofts/panel-suite-backend-node-core' => '^0.1.0',
            ],
            migrations: [
                [
                    'id' => '2026_12_23_0001_create_rbac_role_assignments',
                    'reversible' => true,
                ],
            ],
        );
    }

    public function register(PluginRegistrationContext $context): void
    {
        $this->active = true;

        $context->addResource(new ResourceDefinition(
            slug: $this->rolesResourceSlug,
            label: 'Role',
            pluralLabel: 'Roles',
            table: 'roles',
            fields: [
                new FieldDefinition(name: 'name', label: 'Role Name', type: 'text', required: true),
                new FieldDefinition(
                    name: 'permissions_json',
                    label: 'Permissions Matrix',
                    type: 'textarea',
                    required: true,
                    component: self::COMPONENT_MATRIX_KEY,
                ),
            ],
            columns: [
                new ColumnDefinition(name: 'name', label: 'Role', sortable: true, searchable: true),
                new ColumnDefinition(name: 'permissions_json', label: 'Permissions'),
            ],
            searchableColumns: ['name'],
            sortableColumns: ['id', 'name'],
        ));

        $context->addPage(new PageDefinition(
            slug: 'rbac-matrix',
            label: 'Roles & Permissions',
            navigationGroup: 'Security',
            sort: 90,
            canAccess: static fn (RequestContext $ctx): bool => in_array('admin', $ctx->principal?->roles ?? [], true),
            dataProvider: static fn (RequestContext $ctx): array => [
                'allowed' => in_array('admin', $ctx->principal?->roles ?? [], true),
                'component' => self::COMPONENT_MATRIX_KEY,
                'roles' => ['admin', 'manager', 'viewer'],
            ],
        ));

        $context->addWidget(new WidgetDefinition(
            id: 'rbac-audit',
            kind: 'stats',
            label: 'RBAC Roles Summary',
            lazy: true,
            canView: static fn (RequestContext $ctx): bool => in_array('admin', $ctx->principal?->roles ?? [], true),
        ));

        $context->overrideComponent(self::COMPONENT_MATRIX_KEY, '@ftpsofts/panel-suite-plugin-rbac-ui/matrix');
    }

    public function teardown(): void
    {
        $this->active = false;
    }
}
