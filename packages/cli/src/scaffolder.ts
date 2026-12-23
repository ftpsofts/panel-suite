import path from 'node:path';
import { writeFileSafe, type SafeWriteOptions } from './filesafe.js';

export type SupportedLanguage = 'php' | 'typescript' | 'python';
export type SupportedUiHost = 'html' | 'react' | 'vue' | 'svelte' | 'angular';

export interface InitConfigOptions extends SafeWriteOptions {
  targetDir: string;
  panelId?: string;
  uiHost?: SupportedUiHost;
  routePrefix?: string;
  stateStore?: 'database' | 'redis';
  language?: SupportedLanguage;
  componentPack?: string;
}

export interface MakeEntityOptions extends SafeWriteOptions {
  targetDir: string;
  name: string;
  language?: SupportedLanguage;
  kind?: string;
}

function defaultPackForHost(host: SupportedUiHost): string {
  switch (host) {
    case 'html':
      return '@ftpsofts/panel-suite-ui-html';
    case 'react':
      return '@ftpsofts/panel-suite-components-react-shadcn';
    case 'vue':
      return '@ftpsofts/panel-suite-components-vue-native';
    case 'svelte':
      return '@ftpsofts/panel-suite-components-svelte-native';
    case 'angular':
      return '@ftpsofts/panel-suite-components-angular-native';
  }
}

function toStudly(raw: string): string {
  return raw
    .replace(/[^A-Za-z0-9_-]+/g, ' ')
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join('');
}

function toKebab(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

export function runInit(opts: InitConfigOptions): { exitCode: number; stdout: string; stderr: string } {
  const logs: string[] = [];
  const panelId = opts.panelId ?? 'admin';
  const uiHost: SupportedUiHost = opts.uiHost ?? 'html';
  const language: SupportedLanguage = opts.language ?? 'typescript';
  const routePrefix = opts.routePrefix ?? `/panels/${panelId}`;
  const stateStore = opts.stateStore ?? 'database';
  const componentPack = opts.componentPack ?? defaultPackForHost(uiHost);

  const cfgPath = path.join(opts.targetDir, 'config', 'panel-suite.json');
  const cfg =
    JSON.stringify(
      {
        panel_id: panelId,
        protocol_version: '1.0.0',
        language,
        ui_host: uiHost,
        route_prefix: routePrefix,
        component_pack: componentPack,
        component_mappings: {
          'ps:table': `${componentPack}#TableView`,
          'ps:form': `${componentPack}#FormContainer`,
          'ps:field': `${componentPack}#FieldControl`,
        },
        allowed_overrides: ['ps:table', 'ps:form', 'ps:field'],
        state_store: stateStore,
        plugins: [],
      },
      null,
      2,
    ) + '\n';

  const res = writeFileSafe(cfgPath, cfg, opts, logs);
  if (res.action === 'conflict') {
    return {
      exitCode: 1,
      stdout: logs.join('\n'),
      stderr: `Refusing to overwrite modified ${cfgPath} without --force.`,
    };
  }
  return { exitCode: 0, stdout: logs.join('\n'), stderr: '' };
}

export function runMakeResource(opts: MakeEntityOptions): { exitCode: number; stdout: string; stderr: string } {
  const logs: string[] = [];
  const studly = toStudly(opts.name);
  if (!studly) {
    return { exitCode: 1, stdout: '', stderr: 'Invalid resource name.' };
  }
  const kebab = toKebab(opts.name);
  const slug = kebab.endsWith('s') ? kebab : `${kebab}s`;
  const lang: SupportedLanguage = opts.language ?? 'php';

  let outPath = '';
  let content = '';
  if (lang === 'php') {
    outPath = path.join(opts.targetDir, 'app', 'PanelSuite', 'Resources', `${studly}Resource.php`);
    content = `<?php

declare(strict_types=1);

namespace App\\PanelSuite\\Resources;

use PanelSuite\\Core\\Schema\\ColumnDefinition;
use PanelSuite\\Core\\Schema\\FieldDefinition;
use PanelSuite\\Core\\Schema\\ResourceDefinition;

final class ${studly}Resource
{
    public static function make(): ResourceDefinition
    {
        return new ResourceDefinition(
            slug: '${slug}',
            label: '${studly}',
            pluralLabel: '${studly}s',
            table: '${slug.replace(/-/g, '_')}',
            fields: [
                new FieldDefinition(name: 'name', label: 'Name', type: 'text', required: true),
            ],
            columns: [
                new ColumnDefinition(name: 'name', label: 'Name', sortable: true, searchable: true),
            ],
            searchableColumns: ['name'],
            sortableColumns: ['id', 'name'],
        );
    }
}
`;
  } else if (lang === 'typescript') {
    outPath = path.join(opts.targetDir, 'src', 'panel-suite', 'resources', `${kebab}.ts`);
    content = `import type { ResourceDefinition } from '@ftpsofts/panel-suite-backend-node-core';

export function create${studly}Resource(): ResourceDefinition {
  return {
    slug: '${slug}',
    label: '${studly}',
    pluralLabel: '${studly}s',
    table: '${slug.replace(/-/g, '_')}',
    fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
    columns: [{ name: 'name', label: 'Name', sortable: true, searchable: true }],
    searchableColumns: ['name'],
    sortableColumns: ['id', 'name'],
  };
}
`;
  } else {
    outPath = path.join(opts.targetDir, 'panel_suite_app', 'resources', `${kebab.replace(/-/g, '_')}.py`);
    content = `from panel_suite_core import ColumnDefinition, FieldDefinition, ResourceDefinition


def create_${kebab.replace(/-/g, '_')}_resource() -> ResourceDefinition:
    return ResourceDefinition(
        slug="${slug}",
        label="${studly}",
        plural_label="${studly}s",
        table="${slug.replace(/-/g, '_')}",
        fields=[FieldDefinition(name="name", label="Name", type="text", required=True)],
        columns=[ColumnDefinition(name="name", label="Name", sortable=True, searchable=True)],
        searchable_columns=["name"],
        sortable_columns=["id", "name"],
    )
`;
  }

  const wr = writeFileSafe(outPath, content, opts, logs);
  if (wr.action === 'conflict') {
    return { exitCode: 1, stdout: logs.join('\n'), stderr: `Refusing to overwrite without --force: ${outPath}` };
  }
  return { exitCode: 0, stdout: logs.join('\n'), stderr: '' };
}

export function runMakePage(opts: MakeEntityOptions): { exitCode: number; stdout: string; stderr: string } {
  const logs: string[] = [];
  const studly = toStudly(opts.name);
  if (!studly) return { exitCode: 1, stdout: '', stderr: 'Invalid page name.' };
  const slug = toKebab(opts.name);
  const lang: SupportedLanguage = opts.language ?? 'php';

  let outPath = '';
  let content = '';
  if (lang === 'php') {
    outPath = path.join(opts.targetDir, 'app', 'PanelSuite', 'Pages', `${studly}Page.php`);
    content = `<?php

declare(strict_types=1);

namespace App\\PanelSuite\\Pages;

use PanelSuite\\Core\\Contracts\\RequestContext;
use PanelSuite\\Core\\Schema\\PageDefinition;

final class ${studly}Page
{
    public static function make(): PageDefinition
    {
        return new PageDefinition(
            slug: '${slug}',
            label: '${studly}',
            canAccess: static fn (RequestContext $ctx): bool => $ctx->principal !== null,
            dataProvider: static fn (RequestContext $ctx): array => ['page' => '${slug}', 'tenant' => $ctx->tenant?->slug],
        );
    }
}
`;
  } else if (lang === 'typescript') {
    outPath = path.join(opts.targetDir, 'src', 'panel-suite', 'pages', `${slug}.ts`);
    content = `import type { PageDefinition } from '@ftpsofts/panel-suite-backend-node-core';

export function create${studly}Page(): PageDefinition {
  return {
    slug: '${slug}',
    label: '${studly}',
    canAccess: (ctx) => ctx.principal !== null,
    dataProvider: (ctx) => ({ page: '${slug}', tenant: ctx.tenant?.slug ?? null }),
  };
}
`;
  } else {
    const pyName = slug.replace(/-/g, '_');
    outPath = path.join(opts.targetDir, 'panel_suite_app', 'pages', `${pyName}.py`);
    content = `from panel_suite_core import PageDefinition


def create_${pyName}_page() -> PageDefinition:
    return PageDefinition(
        slug="${slug}",
        label="${studly}",
        can_access=lambda ctx: ctx.principal is not None,
        data_provider=lambda ctx: {"page": "${slug}", "tenant": ctx.tenant.slug if ctx.tenant else None},
    )
`;
  }

  const wr = writeFileSafe(outPath, content, opts, logs);
  if (wr.action === 'conflict') {
    return { exitCode: 1, stdout: logs.join('\n'), stderr: `Refusing to overwrite without --force: ${outPath}` };
  }
  return { exitCode: 0, stdout: logs.join('\n'), stderr: '' };
}

export function runMakeWidget(opts: MakeEntityOptions): { exitCode: number; stdout: string; stderr: string } {
  const logs: string[] = [];
  const studly = toStudly(opts.name);
  if (!studly) return { exitCode: 1, stdout: '', stderr: 'Invalid widget name.' };
  const wid = toKebab(opts.name);
  const kind = opts.kind ?? 'stats';
  const lang: SupportedLanguage = opts.language ?? 'php';

  let outPath = '';
  let content = '';
  if (lang === 'php') {
    outPath = path.join(opts.targetDir, 'app', 'PanelSuite', 'Widgets', `${studly}Widget.php`);
    content = `<?php

declare(strict_types=1);

namespace App\\PanelSuite\\Widgets;

use PanelSuite\\Core\\Contracts\\PersistencePort;
use PanelSuite\\Core\\Contracts\\RequestContext;
use PanelSuite\\Core\\Formatting\\DisplayFormatter;
use PanelSuite\\Core\\Schema\\WidgetDefinition;

final class ${studly}Widget
{
    public static function make(): WidgetDefinition
    {
        return new WidgetDefinition(
            id: '${wid}',
            kind: '${kind}',
            label: '${studly}',
            lazy: true,
            canView: static fn (RequestContext $ctx): bool => $ctx->principal !== null,
            dataProvider: static fn (RequestContext $ctx, PersistencePort $p, DisplayFormatter $fmt): array => ['widget' => '${wid}'],
        );
    }
}
`;
  } else if (lang === 'typescript') {
    outPath = path.join(opts.targetDir, 'src', 'panel-suite', 'widgets', `${wid}.ts`);
    content = `import type { WidgetDefinition } from '@ftpsofts/panel-suite-backend-node-core';

export function create${studly}Widget(): WidgetDefinition {
  return {
    id: '${wid}',
    kind: '${kind}',
    label: '${studly}',
    lazy: true,
    canView: (ctx) => ctx.principal !== null,
    dataProvider: async () => ({ widget: '${wid}' }),
  };
}
`;
  } else {
    const pyName = wid.replace(/-/g, '_');
    outPath = path.join(opts.targetDir, 'panel_suite_app', 'widgets', `${pyName}.py`);
    content = `from panel_suite_core import WidgetDefinition


def create_${pyName}_widget() -> WidgetDefinition:
    return WidgetDefinition(
        id="${wid}",
        kind="${kind}",
        label="${studly}",
        lazy=True,
        can_view=lambda ctx: ctx.principal is not None,
    )
`;
  }

  const wr = writeFileSafe(outPath, content, opts, logs);
  if (wr.action === 'conflict') {
    return { exitCode: 1, stdout: logs.join('\n'), stderr: `Refusing to overwrite without --force: ${outPath}` };
  }
  return { exitCode: 0, stdout: logs.join('\n'), stderr: '' };
}

export function runMakeDriver(opts: MakeEntityOptions): { exitCode: number; stdout: string; stderr: string } {
  const logs: string[] = [];
  const studly = toStudly(opts.name);
  if (!studly) return { exitCode: 1, stdout: '', stderr: 'Invalid driver name.' };
  const slug = toKebab(opts.name);
  const kind = opts.kind ?? 'persistence-adapter';
  const driverDir = path.join(opts.targetDir, 'panel-suite-driver-' + slug);

  const manifest =
    JSON.stringify(
      {
        schema_version: '1.0.0',
        id: `@custom/${slug}`,
        version: '0.1.0',
        kind,
        license: 'MIT',
        panel_suite_range: '^0.1.0',
        protocol_range: '^1.0.0',
        entry_points: {
          node: './src/index.mjs',
        },
        dependencies: {},
        peer_dependencies: {},
      },
      null,
      2,
    ) + '\n';

  const entry = `export class ${studly}Driver {
  capabilities() {
    return {
      adapter_id: '@custom/${slug}',
      adapter_version: '0.1.0',
      tier: 'flat-limited',
      operations: { offset_pagination: true, case_insensitive_search: true, nested_relation_predicates: false },
      transactions: { acid_transactions: false, optimistic_version_check: true },
      supports: (cap) => cap === 'persistence.operations.offset_pagination' || cap === 'persistence.transactions.optimistic_version_check',
    };
  }
  async healthCheck() {
    return true;
  }
}
`;

  const r1 = writeFileSafe(path.join(driverDir, 'plugin.manifest.json'), manifest, opts, logs);
  const r2 = writeFileSafe(path.join(driverDir, 'src', 'index.mjs'), entry, opts, logs);
  if (r1.action === 'conflict' || r2.action === 'conflict') {
    return { exitCode: 1, stdout: logs.join('\n'), stderr: 'Refusing to overwrite driver files without --force.' };
  }
  return { exitCode: 0, stdout: logs.join('\n'), stderr: '' };
}
