import { ProtocolException } from './errors.js';
import type { PageDefinition, PanelDefinition, ResourceDefinition, WidgetDefinition } from './schema.js';

export type PluginKind =
  | 'panel-plugin'
  | 'persistence-adapter'
  | 'state-adapter'
  | 'ui-pack'
  | 'framework-adapter';

export interface PluginMigrationMeta {
  id: string;
  reversible: boolean;
}

export interface PluginManifest {
  schema_version: '1.0.0';
  id: string;
  version: string;
  kind: PluginKind;
  license: string;
  panel_suite_range: string;
  protocol_range: string;
  entry_points: Record<string, string>;
  dependencies: Record<string, string>;
  peer_dependencies?: Record<string, string>;
  migrations?: PluginMigrationMeta[];
}

export function parseSemVer(version: string): [number, number, number, string] {
  const clean = version.trim().replace(/^v/i, '');
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(clean);
  if (!m) {
    throw new ProtocolException('INVALID_PAYLOAD', `Invalid SemVer version: ${version}`);
  }
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ''];
}

export function compareSemVer(a: string, b: string): number {
  const [ma, mia, pa, preA] = parseSemVer(a);
  const [mb, mib, pb, preB] = parseSemVer(b);
  if (ma !== mb) return ma > mb ? 1 : -1;
  if (mia !== mib) return mia > mib ? 1 : -1;
  if (pa !== pb) return pa > pb ? 1 : -1;
  if (preA === preB) return 0;
  if (preA === '') return 1;
  if (preB === '') return -1;
  return preA.localeCompare(preB);
}

export function satisfiesSemVer(version: string, range: string): boolean {
  const trimmed = range.trim();
  if (trimmed === '' || trimmed === '*') {
    parseSemVer(version);
    return true;
  }
  const branches = trimmed.split(/\s*\|\|\s*/);
  for (const branch of branches) {
    const tokens = branch.trim().split(/\s+/).filter(Boolean);
    let ok = true;
    for (const tok of tokens) {
      if (!matchesSemVerToken(version, tok)) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function matchesSemVerToken(version: string, token: string): boolean {
  const [maj, min, pat] = parseSemVer(version);
  if (token.startsWith('^')) {
    const [bmaj, bmin, bpat] = parseSemVer(token.slice(1));
    if (compareSemVer(version, `${bmaj}.${bmin}.${bpat}`) < 0) return false;
    if (bmaj > 0) return maj === bmaj;
    if (bmin > 0) return maj === 0 && min === bmin;
    return maj === 0 && min === 0 && pat === bpat;
  }
  if (token.startsWith('~')) {
    const [bmaj, bmin, bpat] = parseSemVer(token.slice(1));
    return compareSemVer(version, `${bmaj}.${bmin}.${bpat}`) >= 0 && maj === bmaj && min === bmin;
  }
  for (const op of ['>=', '<=', '>', '<', '='] as const) {
    if (token.startsWith(op)) {
      const target = token.slice(op.length).trim();
      const cmp = compareSemVer(version, target);
      if (op === '>=') return cmp >= 0;
      if (op === '<=') return cmp <= 0;
      if (op === '>') return cmp > 0;
      if (op === '<') return cmp < 0;
      return cmp === 0;
    }
  }
  return compareSemVer(version, token) === 0;
}

export class PluginRegistrationContext {
  public readonly resources = new Map<string, ResourceDefinition>();
  public readonly pages = new Map<string, PageDefinition>();
  public readonly widgets = new Map<string, WidgetDefinition>();
  public readonly hooks: Record<string, (payload: unknown) => unknown> = {};
  public readonly componentOverrides = new Map<string, string>();

  public addResource(resource: ResourceDefinition): this {
    if (this.resources.has(resource.slug)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Plugin resource collision on slug: ${resource.slug}`);
    }
    this.resources.set(resource.slug, resource);
    return this;
  }

  public addPage(page: PageDefinition): this {
    if (this.pages.has(page.slug)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Plugin page collision on slug: ${page.slug}`);
    }
    this.pages.set(page.slug, page);
    return this;
  }

  public addWidget(widget: WidgetDefinition): this {
    if (this.widgets.has(widget.id)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Plugin widget collision on ID: ${widget.id}`);
    }
    this.widgets.set(widget.id, widget);
    return this;
  }

  public addHook(name: string, fn: (payload: unknown) => unknown): this {
    if (name in this.hooks) {
      throw new ProtocolException('INVALID_PAYLOAD', `Duplicate hook registration: ${name}`);
    }
    this.hooks[name] = fn;
    return this;
  }

  public overrideComponent(key: string, adapterComponentId: string): this {
    if (this.componentOverrides.has(key)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Component override collision on key: ${key}`);
    }
    this.componentOverrides.set(key, adapterComponentId);
    return this;
  }

  public applyToPanel(base: PanelDefinition): PanelDefinition {
    const resources = { ...(base.resources ?? {}) };
    for (const [slug, res] of this.resources.entries()) {
      if (slug in resources) {
        throw new ProtocolException('INVALID_PAYLOAD', `Panel '${base.id}' resource collision on '${slug}'.`);
      }
      resources[slug] = res;
    }

    const pages = [...(base.pages ?? [])];
    const existingSlugs = new Set(pages.map((p) => p.slug));
    for (const [slug, p] of this.pages.entries()) {
      if (existingSlugs.has(slug)) {
        throw new ProtocolException('INVALID_PAYLOAD', `Panel '${base.id}' page collision on '${slug}'.`);
      }
      pages.push(p);
    }

    const widgets = [...(base.widgets ?? []), ...Array.from(this.widgets.values())];
    return {
      ...base,
      resources,
      pages,
      widgets,
    };
  }
}

export interface PanelPluginContract {
  readonly manifest: PluginManifest;
  register(ctx: PluginRegistrationContext): void;
  teardown?(): void;
}

export class PluginManager {
  public static readonly CORE_VERSION = '0.1.0';
  public static readonly PROTOCOL_VERSION = '1.0.0';

  private readonly entries = new Map<string, { contract: PanelPluginContract; hooks: Record<string, (p: unknown) => unknown> }>();
  private readonly merged = new PluginRegistrationContext();

  constructor(
    private readonly coreVersion: string = PluginManager.CORE_VERSION,
    private readonly protocolVersion: string = PluginManager.PROTOCOL_VERSION,
  ) {}

  public register(plugin: PanelPluginContract): this {
    const m = plugin.manifest;
    if (m.schema_version !== '1.0.0') {
      throw new ProtocolException('INVALID_PAYLOAD', `Unsupported plugin manifest schema_version: ${m.schema_version}`);
    }
    if (!/^[a-z0-9@][a-z0-9._/@-]{1,127}$/.test(m.id)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Invalid plugin ID format: ${m.id}`);
    }
    if (this.entries.has(m.id)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Duplicate plugin ID: ${m.id}`);
    }
    if (!satisfiesSemVer(this.coreVersion, m.panel_suite_range)) {
      throw new ProtocolException(
        'VALIDATION_FAILED',
        `Plugin '${m.id}@${m.version}' requires panel_suite '${m.panel_suite_range}', running '${this.coreVersion}'.`,
      );
    }
    if (!satisfiesSemVer(this.protocolVersion, m.protocol_range)) {
      throw new ProtocolException(
        'VALIDATION_FAILED',
        `Plugin '${m.id}@${m.version}' requires protocol '${m.protocol_range}', running '${this.protocolVersion}'.`,
      );
    }

    const local = new PluginRegistrationContext();
    plugin.register(local);
    for (const r of local.resources.values()) this.merged.addResource(r);
    for (const p of local.pages.values()) this.merged.addPage(p);
    for (const w of local.widgets.values()) this.merged.addWidget(w);
    for (const [k, v] of local.componentOverrides.entries()) this.merged.overrideComponent(k, v);

    this.entries.set(m.id, { contract: plugin, hooks: local.hooks });
    return this;
  }

  public resolvedOrder(): string[] {
    const inDegree = new Map<string, number>();
    const edges = new Map<string, string[]>();
    for (const id of this.entries.keys()) {
      inDegree.set(id, 0);
      edges.set(id, []);
    }
    for (const [id, entry] of this.entries) {
      const deps = entry.contract.manifest.dependencies ?? {};
      for (const [depId, depRange] of Object.entries(deps)) {
        const target = this.entries.get(depId);
        if (!target) {
          throw new ProtocolException('NOT_FOUND', `Plugin '${id}' depends on missing plugin '${depId}'.`);
        }
        if (!satisfiesSemVer(target.contract.manifest.version, depRange)) {
          throw new ProtocolException(
            'VALIDATION_FAILED',
            `Plugin '${id}' requires '${depId}:${depRange}', found '${target.contract.manifest.version}'.`,
          );
        }
        edges.get(depId)!.push(id);
        inDegree.set(id, inDegree.get(id)! + 1);
      }
    }
    const queue = Array.from(inDegree.entries()).filter(([, d]) => d === 0).map(([id]) => id).sort();
    const ordered: string[] = [];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      ordered.push(curr);
      for (const next of edges.get(curr) ?? []) {
        const d = inDegree.get(next)! - 1;
        inDegree.set(next, d);
        if (d === 0) {
          queue.push(next);
          queue.sort();
        }
      }
    }
    if (ordered.length !== this.entries.size) {
      throw new ProtocolException('VALIDATION_FAILED', 'Cyclic plugin dependency detected.');
    }
    return ordered;
  }

  public applyToPanel(panel: PanelDefinition): PanelDefinition {
    this.resolvedOrder();
    return this.merged.applyToPanel(panel);
  }

  public componentOverrides(): Record<string, string> {
    return Object.fromEntries(this.merged.componentOverrides.entries());
  }

  public dispatchHook<T>(hookName: string, payload: T): T {
    let cur: unknown = payload;
    for (const id of this.resolvedOrder()) {
      const fn = this.entries.get(id)?.hooks[hookName];
      if (fn) cur = fn(cur);
    }
    return cur as T;
  }

  public teardownAll(): void {
    for (const id of [...this.resolvedOrder()].reverse()) {
      this.entries.get(id)?.contract.teardown?.();
    }
  }
}
