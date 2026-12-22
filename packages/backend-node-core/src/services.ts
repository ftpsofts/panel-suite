import type {
  ConditionalUpdatePort,
  IdempotencyLedgerPort,
  LockPort,
  PersistencePort,
  PolicyPort,
  RequestContext,
  StateStorePort,
  StoragePort,
} from './contracts.js';
import { ProtocolException } from './errors.js';
import { PayloadGuard, randomHex, sha256Hex } from './payload.js';
import type { PanelDefinition } from './schema.js';
import type { PanelDispatcher } from './dispatcher.js';

export class UploadLifecycleService {
  public static readonly MAX_BYTES = 5_242_880;
  private static readonly ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'application/pdf', 'text/csv']);
  private scannerAvailable = true;

  constructor(
    private readonly persistence: PersistencePort,
    private readonly storage: StoragePort,
    private readonly idempotency: IdempotencyLedgerPort,
    private readonly lock: LockPort | null = null,
  ) {}

  public setScannerAvailable(available: boolean): void {
    this.scannerAvailable = available;
  }

  public async initiateGrant(
    ctx: RequestContext,
    _originalFilename: string,
    declaredSize: number,
    declaredMime: string,
    ttlSeconds = 300,
  ): Promise<Record<string, unknown>> {
    if (!ctx.principal || !ctx.tenant) {
      throw new ProtocolException('UNAUTHENTICATED', 'Authenticated tenant context required for upload grant.');
    }
    if (declaredSize <= 0 || declaredSize > UploadLifecycleService.MAX_BYTES) {
      throw new ProtocolException('VALIDATION_FAILED', 'Declared upload size exceeds quota.');
    }
    if (!UploadLifecycleService.ALLOWED_MIMES.has(declaredMime)) {
      throw new ProtocolException('VALIDATION_FAILED', `Disallowed upload MIME type: ${declaredMime}`);
    }

    const grantId = `att-${randomHex(8)}`;
    const opaqueKey = `quarantine/${ctx.tenant.id}/${ctx.principal.id}/${grantId}.bin`;
    const expiresAt = new Date(ctx.clock.nowMillis() + ttlSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

    return this.persistence.createRecord(ctx, 'attachments', {
      id: grantId,
      owner_user_id: ctx.principal.id,
      resource_type: null,
      resource_id: null,
      state: 'initiated',
      object_key: opaqueKey,
      mime_type: declaredMime,
      byte_size: declaredSize,
      sha256: '0'.repeat(64),
      fencing_token: 0,
      expires_at: expiresAt,
    });
  }

  public async uploadToQuarantine(ctx: RequestContext, grantId: string, bytes: Uint8Array): Promise<Record<string, unknown>> {
    const grant = await this.persistence.findScopedRecord(ctx, 'attachments', grantId);
    const actorId = ctx.principal?.id ?? '';
    if (!grant || String(grant.owner_user_id) !== actorId) {
      throw new ProtocolException('FORBIDDEN', 'Upload grant unauthorized or missing.');
    }
    if (String(grant.state) !== 'initiated') {
      throw new ProtocolException('INVALID_PAYLOAD', 'Upload grant is no longer in initiated state.');
    }

    const size = bytes.byteLength;
    if (size === 0 || size > UploadLifecycleService.MAX_BYTES) {
      await this.updateState(ctx, grantId, { state: 'initiated' }, { state: 'rejected' });
      throw new ProtocolException('VALIDATION_FAILED', 'Uploaded byte size violates quota.');
    }

    const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    const textPreview = new TextDecoder().decode(bytes.subarray(0, 4096));
    if (isZip || isGzip || /<script/i.test(textPreview)) {
      await this.updateState(ctx, grantId, { state: 'initiated' }, { state: 'rejected' });
      throw new ProtocolException('VALIDATION_FAILED', 'Rejected unsafe or compressed payload.');
    }

    await this.updateState(ctx, grantId, { state: 'initiated' }, { state: 'transferring' });
    const digest = sha256Hex(bytes);
    await this.storage.putQuarantine(String(grant.object_key), bytes);

    return this.updateState(ctx, grantId, { state: 'transferring' }, {
      state: 'quarantined',
      byte_size: size,
      sha256: digest,
    });
  }

  public async finalize(
    ctx: RequestContext,
    grantId: string,
    idempotencyKey: string,
    resourceType: string,
    resourceId: string,
    fencingToken: number | null = null,
    afterDbCommitFault?: (committed: Record<string, unknown>) => void,
  ): Promise<Record<string, unknown>> {
    const actorId = ctx.principal?.id ?? 'anonymous';
    const scopeKey = [ctx.panelId, ctx.tenant?.id ?? 'global', actorId, `upload.finalize:${grantId}`].join(':');
    const payloadHash = PayloadGuard.canonicalHash({ grant_id: grantId, resource_type: resourceType, resource_id: resourceId });

    const committed = await this.persistence.transaction(async () => {
      const lookup = await this.idempotency.acquireOrReplay(scopeKey, idempotencyKey, payloadHash);
      if (lookup.status === 'payload_mismatch') {
        throw new ProtocolException('IDEMPOTENCY_PAYLOAD_MISMATCH', 'Upload finalize idempotency key mismatch.');
      }
      if (lookup.status === 'committed' && lookup.outcome) {
        return lookup.outcome;
      }

      const grant = await this.persistence.findScopedRecord(ctx, 'attachments', grantId);
      if (!grant || String(grant.owner_user_id) !== actorId) {
        throw new ProtocolException('FORBIDDEN', 'Attachment finalize unauthorized.');
      }
      if (String(grant.state) === 'attached') {
        return grant;
      }

      const storedToken = Number(grant.fencing_token ?? 0);
      if (fencingToken !== null && fencingToken < storedToken) {
        throw new ProtocolException('STALE_FENCING_TOKEN', `Stale fencing token ${fencingToken} < ${storedToken}.`);
      }
      if (!this.scannerAvailable) {
        throw new ProtocolException('SERVICE_UNAVAILABLE', 'Malware scanner unavailable; upload remains in quarantine.');
      }

      const qKey = String(grant.object_key);
      if (!(await this.storage.existsQuarantine(qKey))) {
        throw new ProtocolException('NOT_FOUND', 'Quarantined upload bytes missing.');
      }

      await this.updateState(ctx, grantId, { state: String(grant.state) }, { state: 'verified' });
      const durableKey = `tenants/${ctx.tenant?.id ?? 'global'}/${resourceType}/${resourceId}/${grantId}.bin`;
      await this.storage.promoteToDurable(qKey, durableKey);

      const updated = await this.updateState(ctx, grantId, { state: 'verified' }, {
        state: 'attached',
        resource_type: resourceType,
        resource_id: resourceId,
        object_key: durableKey,
        fencing_token: fencingToken ?? storedToken + 1,
      });

      await this.idempotency.commitOutcome(scopeKey, idempotencyKey, 1, updated);
      return updated;
    });

    if (afterDbCommitFault) {
      afterDbCommitFault(committed);
    }
    return committed;
  }

  public async sweepExpiredQuarantine(ctx: RequestContext, candidates: Array<Record<string, unknown>>): Promise<string[]> {
    const nowIso = ctx.clock.nowUtc().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const deleted: string[] = [];

    for (const att of candidates) {
      const attId = String(att.id);
      const fresh = (await this.persistence.findScopedRecord(ctx, 'attachments', attId)) ?? att;
      const state = String(fresh.state ?? '');
      if (state === 'attached' || state === 'verified') {
        continue;
      }
      const exp = fresh.expires_at;
      if (typeof exp !== 'string' || exp > nowIso) {
        continue;
      }
      if (this.lock) {
        const lease = await this.lock.acquire(`upload:${attId}`, 'gc-sweeper', 5000);
        if (!lease) continue;
        try {
          await this.storage.deleteQuarantine(String(fresh.object_key));
          await this.updateState(ctx, attId, { state }, { state: 'expired' });
          deleted.push(attId);
        } finally {
          await this.lock.release(`upload:${attId}`, 'gc-sweeper');
        }
      } else {
        await this.storage.deleteQuarantine(String(fresh.object_key));
        await this.updateState(ctx, attId, { state }, { state: 'expired' });
        deleted.push(attId);
      }
    }
    return deleted;
  }

  private async updateState(
    ctx: RequestContext,
    id: string,
    expected: Record<string, unknown>,
    data: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const cond = this.persistence as unknown as ConditionalUpdatePort;
    if (typeof cond.updateRecordConditional !== 'function') {
      throw new ProtocolException('CAPABILITY_UNSUPPORTED', 'Persistence adapter must implement ConditionalUpdatePort.');
    }
    const updated = await cond.updateRecordConditional(ctx, 'attachments', id, expected, data);
    if (!updated) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent attachment state transition conflict.');
    }
    return updated;
  }
}

export class GlobalSearchService {
  public async search(
    ctx: RequestContext,
    panel: PanelDefinition,
    persistence: PersistencePort,
    policy: PolicyPort,
    query: string,
    limitPerResource = 5,
  ): Promise<Record<string, Array<Record<string, unknown>>>> {
    const trimmed = query.trim();
    if (!trimmed) return {};
    const limit = Math.max(1, Math.min(20, limitPerResource));
    const results: Record<string, Array<Record<string, unknown>>> = {};

    for (const resource of Object.values(panel.resources ?? {})) {
      const searchable = resource.searchableColumns ?? [];
      if (searchable.length === 0 || !(await policy.authorize(ctx, resource.slug, 'viewAny'))) {
        continue;
      }
      const page = await persistence.queryRecords(ctx, resource.slug, {
        search: trimmed,
        sort: resource.sortableColumns?.[0] ?? 'id',
        direction: 'asc',
        page: 1,
        perPage: limit,
        searchableColumns: searchable,
        sortableColumns: resource.sortableColumns ?? ['id'],
      });
      const masked = await policy.maskedFields(ctx, resource.slug);
      const hits: Array<Record<string, unknown>> = [];
      for (const row of page.rows) {
        if (!(await policy.authorize(ctx, resource.slug, 'view', row))) {
          continue;
        }
        const details: Record<string, string> = {};
        for (const col of searchable) {
          if (!masked.includes(col) && row[col] !== undefined && row[col] !== null) {
            details[col] = String(row[col]);
          }
        }
        hits.push({
          id: String(row.id),
          resource: resource.slug,
          route_id: `${resource.slug}.view`,
          title: String(row.name ?? row.order_number ?? row.sku ?? row.id),
          details,
        });
      }
      if (hits.length > 0) results[resource.slug] = hits;
    }
    return results;
  }
}

export class NotificationService {
  constructor(private readonly persistence: PersistencePort) {}

  public async sendToActorInbox(
    ctx: RequestContext,
    title: string,
    body: string | null = null,
    targetUserId: string | null = null,
  ): Promise<Record<string, unknown>> {
    if (!ctx.principal || !ctx.tenant) {
      throw new ProtocolException('UNAUTHENTICATED', 'Authenticated tenant context required.');
    }
    return this.persistence.createRecord(ctx, 'notifications', {
      id: `ntf-${randomHex(8)}`,
      user_id: targetUserId ?? ctx.principal.id,
      title,
      body,
      read_at: null,
    });
  }

  public async listInbox(ctx: RequestContext, unreadOnly = false): Promise<Array<Record<string, unknown>>> {
    if (!ctx.principal || !ctx.tenant) {
      throw new ProtocolException('UNAUTHENTICATED', 'Authenticated tenant context required.');
    }
    const page = await this.persistence.queryRecords(ctx, 'notifications', {
      sort: 'created_at',
      direction: 'desc',
      page: 1,
      perPage: 50,
      sortableColumns: ['id', 'created_at'],
      extraWhereEquals: { user_id: ctx.principal.id },
    });
    return unreadOnly ? page.rows.filter((r) => r.read_at === null) : page.rows;
  }

  public async markRead(ctx: RequestContext, notificationId: string): Promise<Record<string, unknown>> {
    const existing = await this.persistence.findScopedRecord(ctx, 'notifications', notificationId);
    if (!existing) throw new ProtocolException('NOT_FOUND', 'Notification not found.');
    if (String(existing.user_id ?? '') !== (ctx.principal?.id ?? '')) {
      throw new ProtocolException('FORBIDDEN', 'Notification belongs to another user.');
    }
    const cond = this.persistence as unknown as ConditionalUpdatePort;
    if (typeof cond.updateRecordConditional !== 'function') {
      throw new ProtocolException('CAPABILITY_UNSUPPORTED', 'ConditionalUpdatePort required.');
    }
    const now = ctx.clock.nowUtc().toISOString().replace(/\.\d{3}Z$/, 'Z');
    return (await cond.updateRecordConditional(ctx, 'notifications', notificationId, { user_id: ctx.principal!.id }, { read_at: now })) ?? existing;
  }
}

export class ImportExportService {
  public static sanitizeCsvCell(value: unknown): string {
    const str = value === null || value === undefined ? '' : String(value);
    if (str !== '' && /^[=+\-@\t\r]/.test(str)) {
      return `'${str}`;
    }
    return str;
  }

  public async executeExport(
    rehydrateContext: () => RequestContext | Promise<RequestContext>,
    persistence: PersistencePort,
    policy: PolicyPort,
    resource: string,
    columns: string[],
  ): Promise<{ job_id: string; owner_id: string; tenant_id: string | null; resource: string; row_count: number; csv: string }> {
    const ctx = await rehydrateContext();
    if (!ctx.principal) {
      throw new ProtocolException('UNAUTHENTICATED', 'Authenticated context required for export.');
    }
    if (!(await policy.authorize(ctx, resource, 'export'))) {
      throw new ProtocolException('FORBIDDEN', `Export authorization revoked or denied for '${resource}'.`);
    }
    const masked = await policy.maskedFields(ctx, resource);
    const visibleCols = columns.filter((c) => !masked.includes(c));
    const lines = [ImportExportService.formatCsvRow(visibleCols)];
    let rowCount = 0;
    let pageNum = 1;
    while (true) {
      const page = await persistence.queryRecords(ctx, resource, { page: pageNum, perPage: 500 });
      for (const row of page.rows) {
        lines.push(ImportExportService.formatCsvRow(visibleCols.map((c) => ImportExportService.sanitizeCsvCell(row[c] ?? ''))));
        rowCount++;
      }
      if (pageNum * 500 >= page.total) break;
      pageNum++;
    }
    return {
      job_id: `exp-${randomHex(8)}`,
      owner_id: ctx.principal.id,
      tenant_id: ctx.tenant?.id ?? null,
      resource,
      row_count: rowCount,
      csv: `${lines.join('\n')}\n`,
    };
  }

  public async authorizeDownload(
    ctx: RequestContext,
    policy: PolicyPort,
    resource: string,
    ownerId: string,
    tenantId: string | null,
  ): Promise<void> {
    if (!ctx.principal) {
      throw new ProtocolException('UNAUTHENTICATED', 'Authentication required for export download.');
    }
    if (tenantId !== null && (ctx.tenant?.id ?? null) !== tenantId) {
      throw new ProtocolException('FORBIDDEN', 'Cross-tenant export download denied.');
    }
    if (ctx.principal.id !== ownerId) {
      throw new ProtocolException('FORBIDDEN', 'Export download restricted to owning actor.');
    }
    if (!(await policy.authorize(ctx, resource, 'export'))) {
      throw new ProtocolException('FORBIDDEN', 'Export download authorization revoked.');
    }
  }

  private static formatCsvRow(cells: string[]): string {
    return cells
      .map((cell) => (/["\n\r,]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell))
      .join(',');
  }
}

export class ExtensionHookRegistry {
  private readonly plugins = new Map<string, { id: string; dependencies: string[]; hooks: Record<string, (p: unknown) => unknown> }>();

  public registerPlugin(id: string, dependencies: string[] = [], hooks: Record<string, (p: unknown) => unknown> = {}): this {
    if (this.plugins.has(id)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Duplicate plugin ID: ${id}`);
    }
    this.plugins.set(id, { id, dependencies, hooks });
    return this;
  }

  public resolvedOrder(): string[] {
    const inDegree = new Map<string, number>();
    const edges = new Map<string, string[]>();
    for (const id of this.plugins.keys()) {
      inDegree.set(id, 0);
      edges.set(id, []);
    }
    for (const [id, plugin] of this.plugins) {
      for (const dep of plugin.dependencies) {
        if (!this.plugins.has(dep)) {
          throw new ProtocolException('NOT_FOUND', `Plugin '${id}' depends on missing plugin '${dep}'.`);
        }
        edges.get(dep)!.push(id);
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
    if (ordered.length !== this.plugins.size) {
      throw new ProtocolException('VALIDATION_FAILED', 'Cyclic plugin dependency detected.');
    }
    return ordered;
  }

  public dispatchHook<T>(hookName: string, payload: T): T {
    let cur: unknown = payload;
    for (const pid of this.resolvedOrder()) {
      const fn = this.plugins.get(pid)?.hooks[hookName];
      if (fn) cur = fn(cur);
    }
    return cur as T;
  }
}

export class ReadinessChecker {
  constructor(
    private readonly persistence: PersistencePort,
    private readonly stateStore: StateStorePort,
    private readonly lock: LockPort | null = null,
  ) {}

  public async check(): Promise<{ http_status: number; ready: boolean; checks: Record<string, string> }> {
    const dbOk = await this.persistence.healthCheck();
    const stateOk = await this.stateStore.healthCheck();
    const lockOk = this.lock === null || (await this.lock.healthCheck());
    const ready = dbOk && stateOk && lockOk;
    return {
      http_status: ready ? 200 : 503,
      ready,
      checks: {
        database: dbOk ? 'ok' : 'unavailable',
        state_store: stateOk ? 'ok' : 'unavailable',
        locks: lockOk ? 'ok' : 'unavailable',
      },
    };
  }
}

export class WsDispatcher {
  private readonly connections = new Map<string | number, { panel_id: string; tenant_id: string | null; actor_id: string }>();

  constructor(
    private readonly panel: PanelDefinition,
    private readonly dispatcher: PanelDispatcher,
  ) {}

  public async authenticateConnection(connId: string | number, ctx: RequestContext): Promise<void> {
    if (!ctx.principal) {
      throw new ProtocolException('UNAUTHENTICATED', 'WebSocket authentication required.');
    }
    if (ctx.panelId !== this.panel.id) {
      throw new ProtocolException('FORBIDDEN', 'WebSocket panel mismatch.');
    }
    const allowedOrigins = this.panel.allowedOrigins ?? ['http://localhost'];
    if (allowedOrigins.length > 0 && !allowedOrigins.includes('*')) {
      let ok = false;
      let reqHost: string | null = null;
      try {
        reqHost = new URL(ctx.trustedOrigin).hostname;
      } catch {
        reqHost = null;
      }
      for (const cand of allowedOrigins) {
        if (cand === ctx.trustedOrigin) {
          ok = true;
          break;
        }
        try {
          if (reqHost && new URL(cand).hostname === reqHost) {
            ok = true;
            break;
          }
        } catch {}
      }
      if (!ok) throw new ProtocolException('FORBIDDEN', 'Untrusted WebSocket Origin.');
    }

    await this.dispatcher.dispatch(ctx, {
      protocol_version: '1.0.0',
      request_id: `ws-auth-${connId}`,
      panel_id: this.panel.id,
      instance_id: `ws-handshake-${connId}`,
      schema_definition_version: this.panel.schemaDefinitionVersion ?? '1.0.0',
      base_revision: 0,
      operation: 'ping',
      target_id: 'ws/handshake',
      payload: {},
    });

    this.connections.set(connId, {
      panel_id: ctx.panelId,
      tenant_id: ctx.tenant?.id ?? null,
      actor_id: ctx.principal.id,
    });
  }

  public disconnect(connId: string | number): void {
    this.connections.delete(connId);
  }

  public async handleMessage(connId: string | number, ctx: RequestContext, envelope: Record<string, unknown>): Promise<Record<string, unknown>> {
    const binding = this.connections.get(connId);
    if (!binding) {
      throw new ProtocolException('UNAUTHENTICATED', 'WebSocket connection not authenticated.');
    }
    if (binding.tenant_id !== (ctx.tenant?.id ?? null) || binding.actor_id !== (ctx.principal?.id ?? '')) {
      throw new ProtocolException('FORBIDDEN', 'WebSocket binding mismatch.');
    }
    return this.dispatcher.dispatch(ctx, envelope);
  }

  public subscribedConnections(tenantId: string | null, actorId?: string | null): Array<string | number> {
    const out: Array<string | number> = [];
    for (const [id, meta] of this.connections.entries()) {
      if (meta.tenant_id !== tenantId) continue;
      if (actorId && meta.actor_id !== actorId) continue;
      out.push(id);
    }
    return out;
  }
}
