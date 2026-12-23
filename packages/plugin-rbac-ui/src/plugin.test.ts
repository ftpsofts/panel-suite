import { describe, expect, it } from 'vitest';
import {
  PluginManager,
  createRequestContext,
  type PanelDefinition,
  type PanelPluginContract,
} from '@ftpsofts/panel-suite-backend-node-core';
import { RBAC_MATRIX_COMPONENT_KEY, createRbacUiPlugin, renderRbacMatrixSummaryHtml } from './index.js';

describe('@ftpsofts/panel-suite-plugin-rbac-ui (OQ-005)', () => {
  it('registers roles resource, rbac-matrix page, widget, component override, and teardown cleanly', () => {
    const pm = new PluginManager();
    const rbac = createRbacUiPlugin();
    pm.register(rbac);

    const basePanel: PanelDefinition = {
      id: 'admin',
      brandName: 'Test Admin',
      routePrefix: '/panels/admin',
      schemaDefinitionVersion: '1.0.0',
      resources: {},
    };
    const extended = pm.applyToPanel(basePanel);
    expect(rbac.state.active).toBe(true);
    expect(extended.resources['roles']).toBeDefined();
    expect(extended.pages?.some((p) => p.slug === 'rbac-matrix')).toBe(true);
    expect(extended.widgets?.some((w) => w.id === 'rbac-audit')).toBe(true);
    expect(pm.componentOverrides()[RBAC_MATRIX_COMPONENT_KEY]).toBe('@ftpsofts/panel-suite-plugin-rbac-ui/matrix');

    const adminCtx = createRequestContext({
      correlationId: 'c1',
      panelId: 'admin',
      principal: { id: 'u1', guard: 'panel', modelType: 'user', roles: ['admin'] },
    });
    const viewerCtx = createRequestContext({
      correlationId: 'c2',
      panelId: 'admin',
      principal: { id: 'u2', guard: 'panel', modelType: 'user', roles: ['viewer'] },
    });
    const matrixPage = extended.pages!.find((p) => p.slug === 'rbac-matrix')!;
    expect(matrixPage.canAccess?.(adminCtx)).toBe(true);
    expect(matrixPage.canAccess?.(viewerCtx)).toBe(false);
    expect(renderRbacMatrixSummaryHtml()).toContain('panel_suite_manage_roles');

    pm.teardownAll();
    expect(rbac.state.active).toBe(false);
  });

  it('rejects duplicate IDs, dependency cycles, collisions, and incompatible SemVer ranges', () => {
    const pm = new PluginManager('0.1.0', '1.0.0');
    const rbac = createRbacUiPlugin();
    pm.register(rbac);

    expect(() => pm.register(rbac)).toThrow(/Duplicate plugin ID/);

    const incompatible: PanelPluginContract = {
      manifest: { ...rbac.manifest, id: 'incompatible-plugin', panel_suite_range: '^9.0.0' },
      register: () => {},
    };
    expect(() => pm.register(incompatible)).toThrow(/requires panel_suite/);

    const cycleA: PanelPluginContract = {
      manifest: { ...rbac.manifest, id: 'cycle-a', dependencies: { 'cycle-b': '^0.1.0' } },
      register: () => {},
    };
    const cycleB: PanelPluginContract = {
      manifest: { ...rbac.manifest, id: 'cycle-b', dependencies: { 'cycle-a': '^0.1.0' } },
      register: () => {},
    };
    pm.register(cycleA).register(cycleB);
    expect(() => pm.resolvedOrder()).toThrow(/Cyclic plugin dependency/);
  });
});
