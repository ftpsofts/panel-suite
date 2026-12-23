import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ALLOWED_KINDS = new Set([
  'panel-plugin',
  'persistence-adapter',
  'state-adapter',
  'ui-pack',
  'framework-adapter',
]);

export interface ConformanceCheckResult {
  name: string;
  status: 'passed' | 'failed' | 'unsupported';
  detail?: string;
}

export function validatePluginManifestObject(raw: Record<string, unknown>): string[] {
  const errs: string[] = [];
  if (raw.schema_version !== '1.0.0') errs.push('schema_version must be "1.0.0"');
  if (typeof raw.id !== 'string' || !/^[a-z0-9@][a-z0-9._/@-]{1,127}$/.test(raw.id)) {
    errs.push(`Invalid plugin id: ${String(raw.id)}`);
  }
  if (typeof raw.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(raw.version)) {
    errs.push(`Invalid SemVer version: ${String(raw.version)}`);
  }
  if (typeof raw.kind !== 'string' || !ALLOWED_KINDS.has(raw.kind)) {
    errs.push(`Invalid plugin kind: ${String(raw.kind)}`);
  }
  if (typeof raw.license !== 'string' || raw.license.length === 0) {
    errs.push('license is required');
  }
  if (typeof raw.panel_suite_range !== 'string' || raw.panel_suite_range.length === 0) {
    errs.push('panel_suite_range is required');
  }
  if (typeof raw.protocol_range !== 'string' || raw.protocol_range.length === 0) {
    errs.push('protocol_range is required');
  }
  if (!raw.entry_points || typeof raw.entry_points !== 'object' || Object.keys(raw.entry_points as object).length === 0) {
    errs.push('entry_points must contain at least one entry point');
  }
  if (!raw.dependencies || typeof raw.dependencies !== 'object' || Array.isArray(raw.dependencies)) {
    errs.push('dependencies object is required');
  }
  return errs;
}

/**
 * Standalone external conformance runner runnable outside monorepo assumptions.
 */
export async function runExternalConformance(driverDir: string): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  const resolved = path.resolve(driverDir);
  const manifestPath = path.join(resolved, 'plugin.manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Missing plugin.manifest.json in driver directory: ${resolved}`,
    };
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  const checks: ConformanceCheckResult[] = [];

  const manifestErrs = validatePluginManifestObject(manifest);
  checks.push({
    name: 'plugin-manifest-schema-1.0.0',
    status: manifestErrs.length === 0 ? 'passed' : 'failed',
    detail: manifestErrs.length > 0 ? manifestErrs.join('; ') : `${String(manifest.id)}@${String(manifest.version)}`,
  });

  if (manifestErrs.length > 0) {
    return {
      exitCode: 1,
      stdout: JSON.stringify({ driver: resolved, checks }, null, 2),
      stderr: `Plugin manifest validation failed: ${manifestErrs.join('; ')}`,
    };
  }

  const entryPoints = manifest.entry_points as Record<string, string>;
  const kind = String(manifest.kind);

  if (entryPoints.node) {
    const entryAbs = path.resolve(resolved, entryPoints.node);
    if (!fs.existsSync(entryAbs)) {
      checks.push({ name: 'entry-point-exists', status: 'failed', detail: `Missing file ${entryAbs}` });
    } else {
      const mod = (await import(pathToFileURL(entryAbs).href)) as Record<string, unknown>;
      checks.push({ name: 'entry-point-loads-outside-monorepo', status: 'passed', detail: Object.keys(mod).join(',') });

      if (kind === 'persistence-adapter') {
        const DriverCtor = Object.values(mod).find(
          (v) => typeof v === 'function' && typeof (v as { prototype?: { capabilities?: unknown } }).prototype?.capabilities === 'function',
        ) as (new () => Record<string, any>) | undefined;
        if (!DriverCtor) {
          checks.push({ name: 'persistence-driver-contract', status: 'failed', detail: 'No driver class exported' });
        } else {
          const drv = new DriverCtor();
          const caps = drv.capabilities();
          const hasCapContract = caps && ['relational-full', 'relational-limited', 'flat-limited'].includes(caps.tier);
          checks.push({ name: 'persistence-capabilities-declared', status: hasCapContract ? 'passed' : 'failed', detail: caps?.tier });
          if (typeof drv.queryRecords === 'function' && typeof drv.createRecord === 'function') {
            const ctxNorth = { tenant: { id: 't-north' } };
            const ctxSouth = { tenant: { id: 't-south' } };
            await drv.createRecord(ctxNorth, 'customers', { id: 'c-1', name: 'North Buyer' });
            const rSouth = await drv.queryRecords(ctxSouth, 'customers', {});
            checks.push({
              name: 'persistence-tenant-isolation',
              status: rSouth.total === 0 ? 'passed' : 'failed',
              detail: `beta-south total=${rSouth.total}`,
            });
            if (caps.tier === 'flat-limited') {
              let joinRejected = false;
              try {
                await drv.queryRecords(ctxNorth, 'orders', { joinRelation: { table: 'customers' } });
              } catch (err: any) {
                joinRejected = err?.code === 'CAPABILITY_UNSUPPORTED' || err?.httpStatus === 422;
              }
              checks.push({
                name: 'flat-limited-explicit-join-rejection',
                status: joinRejected ? 'passed' : 'failed',
              });
              checks.push({
                name: 'SCN-10-relation-join',
                status: 'unsupported',
                detail: 'Declared flat-limited capability explicitly unsupported (reported, never skipped)',
              });
            }
          }
        }
      } else if (kind === 'panel-plugin') {
        const createFn = Object.entries(mod).find(([k, v]) => typeof v === 'function' && /^create/i.test(k))?.[1] as
          | (() => { manifest: unknown; register: (ctx: unknown) => void; teardown?: () => void })
          | undefined;
        if (!createFn) {
          checks.push({ name: 'panel-plugin-contract', status: 'failed', detail: 'No create*Plugin factory found' });
        } else {
          const plugin = createFn();
          const seen = { resources: [] as string[], pages: [] as string[], widgets: [] as string[], overrides: {} as Record<string, string> };
          const mockRegCtx = {
            addResource: (r: { slug: string }) => { seen.resources.push(r.slug); return mockRegCtx; },
            addPage: (p: { slug: string }) => { seen.pages.push(p.slug); return mockRegCtx; },
            addWidget: (w: { id: string }) => { seen.widgets.push(w.id); return mockRegCtx; },
            addHook: () => mockRegCtx,
            overrideComponent: (k: string, v: string) => { seen.overrides[k] = v; return mockRegCtx; },
          };
          plugin.register(mockRegCtx);
          plugin.teardown?.();
          checks.push({
            name: 'panel-plugin-register-and-teardown',
            status: seen.resources.length + seen.pages.length + seen.widgets.length > 0 ? 'passed' : 'failed',
            detail: `resources=[${seen.resources.join(',')}] pages=[${seen.pages.join(',')}]`,
          });
        }
      }
    }
  } else if (entryPoints.ui) {
    const uiAbs = path.resolve(resolved, entryPoints.ui);
    const mod = (await import(pathToFileURL(uiAbs).href)) as Record<string, unknown>;
    const factory = Object.values(mod).find((v) => typeof v === 'function') as (() => Record<string, any>) | undefined;
    const pack = factory ? factory() : null;
    const html = pack?.TableView?.([{ cells: { credit_limit: { raw: '1234.57', display: '<$1,234.57>' } } }]) ?? '';
    checks.push({
      name: 'ui-pack-canonical-escaping',
      status: html.includes('&lt;$1,234.57&gt;') && !html.includes('<$1,234.57>') ? 'passed' : 'failed',
    });
  }

  const failed = checks.filter((c) => c.status === 'failed');
  return {
    exitCode: failed.length === 0 ? 0 : 1,
    stdout: JSON.stringify({ driver: resolved, id: manifest.id, version: manifest.version, checks }, null, 2),
    stderr: failed.length > 0 ? `Conformance failed: ${failed.map((f) => f.name).join(', ')}` : '',
  };
}
