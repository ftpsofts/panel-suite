import {
  type PanelPluginContract,
  type PluginManifest,
  type PluginRegistrationContext,
  type RequestContext,
} from '@ftpsofts/panel-suite-backend-node-core';

export const RBAC_MATRIX_COMPONENT_KEY = 'rbac:matrix';

export interface RoleDefinitionRecord {
  id: string;
  name: string;
  permissions: string[];
  tenantScoped: boolean;
}

export const DEFAULT_RBAC_ROLES: RoleDefinitionRecord[] = [
  {
    id: 'role-admin',
    name: 'admin',
    permissions: [
      'panel_suite_view',
      'panel_suite_create',
      'panel_suite_edit',
      'panel_suite_delete',
      'panel_suite_view_tax_id',
      'panel_suite_manage_roles',
    ],
    tenantScoped: true,
  },
  {
    id: 'role-manager',
    name: 'manager',
    permissions: ['panel_suite_view', 'panel_suite_create', 'panel_suite_edit'],
    tenantScoped: true,
  },
  {
    id: 'role-viewer',
    name: 'viewer',
    permissions: ['panel_suite_view'],
    tenantScoped: true,
  },
];

export function canManageRbacRoles(ctx: RequestContext): boolean {
  const roles = ctx.principal?.roles ?? [];
  return roles.includes('admin');
}

export function renderRbacMatrixSummaryHtml(roles: readonly RoleDefinitionRecord[] = DEFAULT_RBAC_ROLES): string {
  const rows = roles
    .map(
      (r) =>
        `<tr data-role="${r.name}"><td>${r.name}</td><td>${r.permissions.join(', ')}</td><td>${r.tenantScoped ? 'tenant' : 'global'}</td></tr>`,
    )
    .join('');
  return `<table data-testid="rbac-matrix-table"><thead><tr><th>Role</th><th>Permissions</th><th>Scope</th></tr></thead><tbody>${rows}</tbody></table>`;
}

export const rbacPluginManifest: PluginManifest = {
  schema_version: '1.0.0',
  id: '@ftpsofts/panel-suite-plugin-rbac-ui',
  version: '0.1.0',
  kind: 'panel-plugin',
  license: 'MIT',
  panel_suite_range: '^0.1.0',
  protocol_range: '^1.0.0',
  entry_points: {
    node: './dist/index.js',
    php: './php/RbacUiPlugin.php',
  },
  dependencies: {},
  peer_dependencies: {
    '@ftpsofts/panel-suite-backend-node-core': '^0.1.0',
  },
  migrations: [
    {
      id: '2026_12_23_0001_create_rbac_role_assignments',
      reversible: true,
    },
  ],
};

/**
 * Optional Role & Permission Management UI Extension Showcase (OQ-005).
 */
export function createRbacUiPlugin(options?: {
  rolesResourceSlug?: string;
  initialRoles?: RoleDefinitionRecord[];
}): PanelPluginContract & { state: { active: boolean; roles: RoleDefinitionRecord[] } } {
  const slug = options?.rolesResourceSlug ?? 'roles';
  const state = {
    active: false,
    roles: [...(options?.initialRoles ?? DEFAULT_RBAC_ROLES)],
  };

  return {
    manifest: rbacPluginManifest,
    state,
    register(ctx: PluginRegistrationContext): void {
      state.active = true;
      ctx.addResource({
        slug,
        label: 'Role',
        pluralLabel: 'Roles',
        table: 'roles',
        fields: [
          { name: 'name', label: 'Role Name', type: 'text', required: true },
          {
            name: 'permissions_json',
            label: 'Permissions Matrix',
            type: 'textarea',
            required: true,
            component: RBAC_MATRIX_COMPONENT_KEY,
          },
        ],
        columns: [
          { name: 'name', label: 'Role', sortable: true, searchable: true },
          { name: 'permissions_json', label: 'Permissions', sortable: false },
        ],
        searchableColumns: ['name'],
        sortableColumns: ['id', 'name'],
        requiredCapabilities: ['persistence.operations.offset_pagination'],
      });

      ctx.addPage({
        slug: 'rbac-matrix',
        label: 'Roles & Permissions',
        navigationGroup: 'Security',
        sort: 90,
        canAccess: (reqCtx) => canManageRbacRoles(reqCtx),
        dataProvider: (reqCtx) => ({
          allowed: canManageRbacRoles(reqCtx),
          roles: state.roles,
          component: RBAC_MATRIX_COMPONENT_KEY,
        }),
      });

      ctx.addWidget({
        id: 'rbac-audit',
        kind: 'stats',
        label: 'RBAC Roles Summary',
        lazy: true,
        canView: (reqCtx) => canManageRbacRoles(reqCtx),
        dataProvider: async () => ({
          total_roles: state.roles.length,
          restricted_roles: state.roles.filter((r) => !r.permissions.includes('panel_suite_manage_roles')).length,
        }),
      });

      ctx.overrideComponent(RBAC_MATRIX_COMPONENT_KEY, '@ftpsofts/panel-suite-plugin-rbac-ui/matrix');

      ctx.addHook('rbac.roles.list', () => state.roles);
    },
    teardown(): void {
      state.active = false;
    },
  };
}
