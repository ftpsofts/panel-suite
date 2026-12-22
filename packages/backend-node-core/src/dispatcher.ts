import type {
  IdempotencyLedgerPort,
  LockPort,
  OutboxPort,
  PanelInstance,
  PersistencePort,
  PolicyPort,
  RelationalPersistencePort,
  RequestContext,
  SoftDeletePersistencePort,
  StateStorePort,
  StoragePort,
  TableQuery,
  TenantDirectoryPort,
} from './contracts.js';
import { ActionCancelException, ActionHaltException, ProtocolException } from './errors.js';
import { DisplayFormatter, InputParser } from './formatting.js';
import { JsonPatch, PayloadGuard, randomHex, type Rfc6902Op } from './payload.js';
import {
  createGetSet,
  ExprAst,
  MutationJournal,
  NodeId,
  RepeaterStateEngine,
  RichTextProcessor,
  type ActionDefinition,
  type FieldDefinition,
  type PageDefinition,
  type PanelDefinition,
  type ResourceDefinition,
  type WidgetDefinition,
} from './schema.js';
import { ExtensionHookRegistry, GlobalSearchService, UploadLifecycleService } from './services.js';

export class PanelDispatcher {
  public static readonly PROTOCOL_VERSION = '1.0.0';
  public static readonly MAX_CASCADE_DEPTH = 32;
  public static readonly INSTANCE_TTL_MS = 3_600_000;

  private readonly formatter: DisplayFormatter;
  private readonly inputParser: InputParser;
  private readonly repeaterEngine: RepeaterStateEngine;
  private readonly richTextProcessor: RichTextProcessor;
  private readonly globalSearch: GlobalSearchService;
  private readonly uploadService: UploadLifecycleService | null;

  constructor(
    private readonly panel: PanelDefinition,
    private readonly persistence: PersistencePort,
    private readonly stateStore: StateStorePort,
    private readonly idempotency: IdempotencyLedgerPort,
    private readonly policy: PolicyPort,
    opts?: {
      formatter?: DisplayFormatter;
      inputParser?: InputParser;
      storage?: StoragePort | null;
      lock?: LockPort | null;
      uploadService?: UploadLifecycleService | null;
      extensions?: ExtensionHookRegistry | null;
      outbox?: OutboxPort | null;
      afterDbCommitHook?: ((outcome: Record<string, unknown>) => void) | null;
    },
  ) {
    this.formatter = opts?.formatter ?? new DisplayFormatter();
    this.inputParser = opts?.inputParser ?? new InputParser();
    this.repeaterEngine = new RepeaterStateEngine();
    this.richTextProcessor = new RichTextProcessor(this.persistence);
    this.globalSearch = new GlobalSearchService();
    this.storage = opts?.storage ?? null;
    this.lock = opts?.lock ?? null;
    this.extensions = opts?.extensions ?? null;
    this.outbox = opts?.outbox ?? null;
    this.afterDbCommitHook = opts?.afterDbCommitHook ?? null;
    this.uploadService =
      opts?.uploadService ??
      (this.storage ? new UploadLifecycleService(this.persistence, this.storage, this.idempotency, this.lock) : null);

    this.validateBootCapabilities();
  }

  private readonly storage: StoragePort | null;
  private readonly lock: LockPort | null;
  private readonly extensions: ExtensionHookRegistry | null;
  private readonly outbox: OutboxPort | null;
  private afterDbCommitHook: ((outcome: Record<string, unknown>) => void) | null;

  public setAfterDbCommitHook(hook: ((outcome: Record<string, unknown>) => void) | null): void {
    this.afterDbCommitHook = hook;
  }

  public validateBootCapabilities(): void {
    const caps = this.persistence.capabilities();
    for (const req of this.panel.requiredCapabilities ?? []) {
      if (!caps.supports(req)) {
        throw new ProtocolException('CAPABILITY_UNSUPPORTED', `Panel '${this.panel.id}' requires unsupported capability: ${req}`);
      }
    }
    for (const w of this.panel.widgets ?? []) {
      for (const req of w.requiredCapabilities ?? []) {
        if (!caps.supports(req)) {
          throw new ProtocolException('CAPABILITY_UNSUPPORTED', `Widget '${w.id}' requires unsupported capability: ${req}`);
        }
      }
    }
    for (const res of Object.values(this.panel.resources ?? {})) {
      for (const req of res.requiredCapabilities ?? []) {
        if (!caps.supports(req)) {
          throw new ProtocolException('CAPABILITY_UNSUPPORTED', `Resource '${res.slug}' requires unsupported capability: ${req}`);
        }
      }
    }
  }

  public capabilitiesManifest(runtimeId = 'node', runtimeVersion = '24.10.0'): Record<string, unknown> {
    return {
      schema_version: '1.0.0',
      protocol_version: PanelDispatcher.PROTOCOL_VERSION,
      required_capabilities: this.panel.requiredCapabilities ?? [],
      optional_capabilities: ['ui.react', 'ui.html', 'persistence.transactions.acid_transactions'],
      persistence: this.persistence.capabilities().toJSON(),
      runtime: {
        language: 'typescript',
        runtime_id: runtimeId,
        runtime_version: runtimeVersion,
        execution_model: 'async-event-loop',
        shared_state_store: true,
        distributed_locks_fencing: this.lock !== null,
        background_jobs: true,
        context_isolation_verified: true,
      },
      transport: {
        http: true,
        websocket: true,
        sse: false,
        max_payload_bytes: PayloadGuard.MAX_PAYLOAD_BYTES,
        max_json_depth: PayloadGuard.MAX_DEPTH,
      },
      storage: {
        streaming_proxy: this.storage !== null,
        presigned_multipart: false,
        quarantine_isolation: this.storage !== null,
        malware_scanner_hook: this.storage !== null,
        max_streaming_bytes: UploadLifecycleService.MAX_BYTES,
      },
      ui: {
        host: 'react',
        ssr_supported: true,
        bundler_required: false,
      },
    };
  }

  public async bootstrap(
    ctx: RequestContext,
    routeId: string,
    recordId: string | null = null,
    requiredCapabilities: string[] = [],
    requestedInstanceId: string | null = null,
  ): Promise<Record<string, unknown>> {
    await this.assertAuthorizedPanelAndTenant(ctx);
    this.assertRequiredCapabilities(requiredCapabilities);

    const instanceId = requestedInstanceId ?? `inst-${randomHex(12)}`;
    const state = await this.buildInitialState(ctx, routeId, recordId);
    const snapshot = await this.buildSnapshot(ctx, routeId, recordId, state);

    const instance: PanelInstance = {
      instanceId,
      panelId: this.panel.id,
      tenantId: ctx.tenant?.id ?? null,
      principalId: ctx.principal!.id,
      sessionId: ctx.sessionId,
      routeId,
      schemaDefinitionVersion: this.panel.schemaDefinitionVersion ?? '1.0.0',
      revision: 1,
      state,
      lastSnapshot: snapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    await this.stateStore.create(instance);

    return this.responseEnvelope({
      requestId: ctx.correlationId,
      instanceId,
      revision: 1,
      syncMode: 'snapshot',
      snapshot,
    });
  }

  public async dispatch(ctx: RequestContext, request: Record<string, unknown>): Promise<Record<string, unknown>> {
    PayloadGuard.assertSafe(request);
    await this.assertAuthorizedPanelAndTenant(ctx);

    const requestId = String(request.request_id ?? ctx.correlationId);
    const protocolVersion = String(request.protocol_version ?? '');
    if (protocolVersion !== PanelDispatcher.PROTOCOL_VERSION) {
      throw new ProtocolException('INVALID_PAYLOAD', `Unsupported protocol version: ${protocolVersion}`);
    }

    const panelId = String(request.panel_id ?? '');
    if (panelId !== this.panel.id) {
      throw new ProtocolException('FORBIDDEN', 'Panel mismatch.');
    }

    const reqCaps = Array.isArray(request.required_capabilities) ? (request.required_capabilities as string[]) : [];
    this.assertRequiredCapabilities(reqCaps);

    const operation = String(request.operation ?? '');
    if (operation === 'ping') {
      return this.responseEnvelope({
        requestId,
        instanceId: String(request.instance_id ?? 'ping-instance'),
        revision: Number(request.base_revision ?? 0),
        syncMode: 'noop',
      });
    }

    const instanceId = String(request.instance_id ?? '');
    const instance = await this.stateStore.load(instanceId);
    if (!instance) {
      throw new ProtocolException('NOT_FOUND', 'Panel instance not found or expired.');
    }

    await this.assertInstanceBinding(ctx, instance);

    const schemaVersion = String(request.schema_definition_version ?? '');
    if (schemaVersion !== instance.schemaDefinitionVersion) {
      throw new ProtocolException('SCHEMA_VERSION_STALE', 'Schema definition version mismatch; resync required.');
    }

    if (operation === 'resync') {
      const recId = typeof instance.state.record_id === 'string' ? instance.state.record_id : null;
      const snapshot = await this.buildSnapshot(ctx, instance.routeId, recId, instance.state);
      await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, {
        ...instance,
        lastSnapshot: snapshot,
        expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
      });
      return this.responseEnvelope({
        requestId,
        instanceId: instance.instanceId,
        revision: instance.revision,
        syncMode: 'snapshot',
        snapshot,
      });
    }

    const baseRevision = request.base_revision;
    if (typeof baseRevision !== 'number' || !Number.isInteger(baseRevision) || baseRevision !== instance.revision) {
      throw new ProtocolException(
        'REVISION_CONFLICT',
        `Stale base_revision ${String(baseRevision)}; current revision is ${instance.revision}.`,
      );
    }

    const targetId = String(request.target_id ?? '');
    const payload = (request.payload && typeof request.payload === 'object' && !Array.isArray(request.payload)
      ? request.payload
      : {}) as Record<string, unknown>;

    switch (operation) {
      case 'field.update':
      case 'field.blur':
        return this.handleFieldUpdate(ctx, instance, requestId, targetId, payload, request.edit_seq);
      case 'repeater.add':
      case 'repeater.add_between':
      case 'repeater.clone':
      case 'repeater.delete':
      case 'repeater.reorder':
        return this.handleRepeaterIntent(ctx, instance, requestId, operation, targetId, payload);
      case 'upload.grant':
        return this.handleUploadGrant(ctx, instance, requestId, targetId, payload);
      case 'upload.finalize':
        return this.handleUploadFinalize(ctx, instance, requestId, payload, request.idempotency_key);
      case 'action.mount':
        return this.handleActionMount(ctx, instance, requestId, targetId, payload);
      case 'action.step':
        return this.handleActionStep(ctx, instance, requestId, payload);
      case 'action.cancel':
        return this.handleActionCancel(ctx, instance, requestId);
      case 'table.query':
        return this.handleTableQuery(ctx, instance, requestId, payload);
      case 'table.select':
        return this.handleTableSelect(ctx, instance, requestId, payload);
      case 'table.reorder':
        return this.handleTableReorder(ctx, instance, requestId, payload);
      case 'search.query':
        return this.handleSearchQuery(ctx, instance, requestId, payload);
      case 'action.call':
        return this.handleActionCall(ctx, instance, requestId, targetId, payload, request.idempotency_key);
      default:
        throw new ProtocolException('INVALID_PAYLOAD', `Unsupported operation: ${operation}`);
    }
  }

  private async assertAuthorizedPanelAndTenant(ctx: RequestContext): Promise<void> {
    if (!this.isOriginAllowed(ctx.trustedOrigin)) {
      throw new ProtocolException('FORBIDDEN', `Untrusted origin for panel '${this.panel.id}': ${ctx.trustedOrigin}`);
    }
    if (!ctx.principal) {
      throw new ProtocolException('UNAUTHENTICATED', 'Authentication required.');
    }
    if (!(await this.policy.canAccessPanel(ctx, this.panel.id))) {
      throw new ProtocolException('FORBIDDEN', 'Access to panel denied.');
    }
    if (this.panel.tenancyRequired && !ctx.tenant) {
      throw new ProtocolException('FORBIDDEN', 'Tenant context is required.');
    }
    if (ctx.tenant && !(await this.policy.canAccessTenant(ctx, ctx.tenant.id))) {
      throw new ProtocolException('FORBIDDEN', 'Access to tenant denied.');
    }
  }

  private isOriginAllowed(origin: string): boolean {
    const allowed = this.panel.allowedOrigins ?? ['http://localhost'];
    if (allowed.length === 0 || allowed.includes('*') || allowed.includes(origin)) return true;
    try {
      const reqUrl = new URL(origin);
      for (const cand of allowed) {
        const candUrl = new URL(cand);
        if (!candUrl.port && reqUrl.protocol === candUrl.protocol && (reqUrl.hostname === candUrl.hostname || (candUrl.hostname === 'localhost' && reqUrl.hostname === '127.0.0.1'))) {
          return true;
        }
      }
    } catch {}
    return false;
  }

  private assertRequiredCapabilities(required: unknown[]): void {
    const caps = this.persistence.capabilities();
    for (const cap of required) {
      if (typeof cap !== 'string') {
        throw new ProtocolException('CAPABILITY_UNSUPPORTED', 'Unsupported required capability: invalid');
      }
      if (cap === 'ui.react' || cap === 'ui.html') continue;
      if (cap === 'storage.quarantine_isolation' && this.storage !== null) continue;
      if (!caps.supports(cap)) {
        throw new ProtocolException('CAPABILITY_UNSUPPORTED', `Unsupported required capability: ${cap}`);
      }
    }
  }

  private async assertInstanceBinding(ctx: RequestContext, instance: PanelInstance): Promise<void> {
    if (instance.state.invalidated_tenant_switch === true) {
      throw new ProtocolException('FORBIDDEN', 'Instance invalidated after tenant switch.');
    }
    if (instance.panelId !== this.panel.id) {
      throw new ProtocolException('FORBIDDEN', 'Instance panel binding mismatch.');
    }
    if (instance.tenantId !== (ctx.tenant?.id ?? null)) {
      throw new ProtocolException('FORBIDDEN', 'Cross-tenant instance access denied.');
    }
    if (instance.principalId !== (ctx.principal?.id ?? '')) {
      throw new ProtocolException('FORBIDDEN', 'Cross-principal instance access denied.');
    }
    if (instance.sessionId !== null && ctx.sessionId !== null && instance.sessionId !== ctx.sessionId) {
      throw new ProtocolException('FORBIDDEN', 'Session mismatch.');
    }
    if (ctx.clock.nowMillis() > instance.expiresAtEpochMs) {
      await this.stateStore.delete(instance.instanceId);
      throw new ProtocolException('UNAUTHENTICATED', 'Panel instance expired.');
    }
  }

  private async handleFieldUpdate(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    targetId: string,
    payload: Record<string, unknown>,
    editSeq: unknown,
  ): Promise<Record<string, unknown>> {
    const recId = typeof instance.state.record_id === 'string' ? instance.state.record_id : null;
    const [resource, mode] = this.resolveRoute(instance.routeId, recId);
    const ability = mode === 'create' ? 'create' : 'update';
    const record = recId ? await this.persistence.findScopedRecord(ctx, resource.slug, recId) : null;
    if (recId && !record) throw new ProtocolException('NOT_FOUND', 'Record not found.');
    if (!(await this.policy.authorize(ctx, resource.slug, ability, record))) {
      throw new ProtocolException('FORBIDDEN', 'Forbidden.');
    }

    const state = structuredClone(instance.state) as Record<string, unknown>;
    const form = (state.form && typeof state.form === 'object' ? state.form : {}) as Record<string, unknown>;
    const serverMutations: Array<Record<string, unknown>> = [];
    const nextRev = instance.revision + 1;

    const segments = this.parseFormPath(targetId);
    if (segments.length > 1) {
      this.updateNestedField(ctx, resource, form, segments, payload.value ?? null, serverMutations, nextRev);
    } else {
      const fieldName = NodeId.extractFieldName(targetId);
      const field = resource.fields.find((f) => f.name === fieldName);
      if (!field || field.writable === false || field.readonly) {
        throw new ProtocolException('FORBIDDEN', `Field '${fieldName}' is not writable.`);
      }
      if (field.disabledWhenAst && ExprAst.evaluate(field.disabledWhenAst, form)) {
        throw new ProtocolException('FORBIDDEN', `Field '${fieldName}' is currently disabled.`);
      }
      let value: unknown = payload.value ?? null;
      if (field.type === 'decimal' && value !== null && value !== '') {
        try {
          value = this.inputParser.parseDecimal(value, ctx);
        } catch {}
      }
      form[fieldName] = value;
      await this.runReactiveCallbacks(resource, field, value, form, serverMutations, nextRev);
    }

    state.form = form;
    const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recId, state);
    const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      lastSnapshot: nextSnapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }

    const ack: Record<string, number> = {};
    if (typeof editSeq === 'number' && Number.isInteger(editSeq)) {
      ack[targetId] = editSeq;
    }

    return this.responseEnvelope({
      requestId,
      instanceId: instance.instanceId,
      revision: nextRev,
      syncMode: 'patch',
      patch,
      ackEditSeq: ack,
      serverMutations,
    });
  }

  private async runReactiveCallbacks(
    resource: ResourceDefinition,
    triggerField: FieldDefinition,
    value: unknown,
    form: Record<string, unknown>,
    serverMutations: Array<Record<string, unknown>>,
    revision: number,
  ): Promise<void> {
    const queue: Array<{ field: FieldDefinition; value: unknown; depth: number }> = [{ field: triggerField, value, depth: 0 }];
    const visitedCount: Record<string, number> = {};

    while (queue.length > 0) {
      const item = queue.shift()!;
      if (item.depth > PanelDispatcher.MAX_CASCADE_DEPTH) {
        throw new ProtocolException('VALIDATION_FAILED', 'Reactive callback cascade exceeded maximum depth.');
      }
      visitedCount[item.field.name] = (visitedCount[item.field.name] ?? 0) + 1;
      if (visitedCount[item.field.name]! > 4) {
        throw new ProtocolException('VALIDATION_FAILED', `Reactive cycle detected on field '${item.field.name}'.`);
      }
      if (!item.field.afterStateUpdated) continue;

      const { get, set } = createGetSet(form);
      await item.field.afterStateUpdated(item.value, get, set);
      for (const mut of set.drainMutations()) {
        serverMutations.push({
          path: NodeId.field('form', mut.field),
          cause: 'reactive_callback',
          revision,
          originating_intent: 'field.update',
        });
        if (mut.triggerHooks) {
          const nextField = resource.fields.find((f) => f.name === mut.field);
          if (nextField) {
            queue.push({ field: nextField, value: mut.value, depth: item.depth + 1 });
          }
        }
      }
    }
  }

  private parseFormPath(targetId: string): Array<{ field: string; itemId: string | null }> {
    const parts = targetId.split('/');
    if (parts[0] === 'form') parts.shift();
    return parts.filter(Boolean).map((p) => {
      const idx = p.indexOf('#');
      return idx === -1 ? { field: p, itemId: null } : { field: p.slice(0, idx), itemId: p.slice(idx + 1) };
    });
  }

  private updateNestedField(
    ctx: RequestContext,
    resource: ResourceDefinition,
    form: Record<string, unknown>,
    segments: Array<{ field: string; itemId: string | null }>,
    rawValue: unknown,
    serverMutations: Array<Record<string, unknown>>,
    nextRev: number,
  ): void {
    const rootField = resource.fields.find((f) => f.name === segments[0]!.field);
    if (!rootField) throw new ProtocolException('NOT_FOUND', `Unknown field '${segments[0]!.field}'.`);

    let cursor: Record<string, unknown> = form;
    let def: FieldDefinition = rootField;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!;
      const colMap = cursor[seg.field] as Record<string, Record<string, unknown>> | undefined;
      if (!seg.itemId || !colMap || !colMap[seg.itemId]) {
        throw new ProtocolException('NOT_FOUND', `Nested repeater item missing at segment '${seg.field}'.`);
      }
      cursor = colMap[seg.itemId]!;
      const nextName = segments[i + 1]!.field;
      const nextDef = (def.schema ?? []).find((c) => c.name === nextName);
      if (!nextDef) throw new ProtocolException('NOT_FOUND', `Unknown nested schema field '${nextName}'.`);
      def = nextDef;
    }

    const leafName = segments[segments.length - 1]!.field;
    if (def.writable === false || def.readonly) {
      throw new ProtocolException('FORBIDDEN', `Field '${leafName}' is not writable.`);
    }
    let val = rawValue;
    if (def.type === 'decimal' && val !== null && val !== '') {
      try {
        val = this.inputParser.parseDecimal(val, ctx);
      } catch {}
    }
    cursor[leafName] = val;

    if (rootField.ancestorMutate) {
      const before = { ...form };
      const mutated = rootField.ancestorMutate(form, new MutationJournal());
      Object.assign(form, mutated);
      for (const k of Object.keys(form)) {
        if (k !== rootField.name && before[k] !== form[k]) {
          serverMutations.push({
            path: NodeId.field('form', k),
            cause: 'reactive_callback',
            revision: nextRev,
            originating_intent: 'field.update',
          });
        }
      }
    }
  }

  private async handleRepeaterIntent(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    operation: string,
    targetId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const recId = typeof instance.state.record_id === 'string' ? instance.state.record_id : null;
    const [resource, mode] = this.resolveRoute(instance.routeId, recId);
    const ability = mode === 'create' ? 'create' : 'update';
    const record = recId ? await this.persistence.findScopedRecord(ctx, resource.slug, recId) : null;
    if (!(await this.policy.authorize(ctx, resource.slug, ability, record))) {
      throw new ProtocolException('FORBIDDEN', 'Forbidden.');
    }

    const segments = this.parseFormPath(targetId);
    if (segments.length === 0) throw new ProtocolException('INVALID_PAYLOAD', 'Invalid repeater target_id.');
    const rootField = resource.fields.find((f) => f.name === segments[0]!.field);
    if (!rootField) throw new ProtocolException('NOT_FOUND', `Unknown field '${segments[0]!.field}'.`);

    const state = structuredClone(instance.state) as Record<string, unknown>;
    let form = (state.form && typeof state.form === 'object' ? state.form : {}) as Record<string, unknown>;

    let parent: Record<string, unknown> = form;
    let targetDef: FieldDefinition = rootField;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!;
      const colMap = parent[seg.field] as Record<string, Record<string, unknown>> | undefined;
      if (!seg.itemId || !colMap || !colMap[seg.itemId]) {
        throw new ProtocolException('NOT_FOUND', `Repeater parent item missing: ${seg.field}#${seg.itemId}`);
      }
      parent = colMap[seg.itemId]!;
      const nextName = segments[i + 1]!.field;
      const nextDef = (targetDef.schema ?? []).find((c) => c.name === nextName);
      if (!nextDef) throw new ProtocolException('NOT_FOUND', `Unknown nested repeater '${nextName}'.`);
      targetDef = nextDef;
    }

    const repName = segments[segments.length - 1]!.field;
    if (targetDef.type !== 'repeater' && targetDef.type !== 'builder') {
      throw new ProtocolException('INVALID_PAYLOAD', `Target '${repName}' is not a repeater or builder.`);
    }
    if (targetDef.disabledWhenAst && ExprAst.evaluate(targetDef.disabledWhenAst, form)) {
      throw new ProtocolException('FORBIDDEN', `Repeater '${repName}' is disabled.`);
    }

    let items: Record<string, Record<string, unknown>>;
    const rawItems = parent[repName];
    if (Array.isArray(rawItems)) {
      items = this.repeaterEngine.hydrate(rawItems as Array<Record<string, unknown>>);
    } else if (rawItems && typeof rawItems === 'object') {
      items = rawItems as Record<string, Record<string, unknown>>;
    } else {
      items = {};
    }

    const journal = new MutationJournal();
    const serverMutations: Array<Record<string, unknown>> = [];
    const nextRev = instance.revision + 1;

    if (operation === 'repeater.add' || operation === 'repeater.add_between') {
      if (targetDef.maxItems !== null && targetDef.maxItems !== undefined && Object.keys(items).length >= targetDef.maxItems) {
        throw new ProtocolException('VALIDATION_FAILED', `Repeater '${repName}' reached max_items (${targetDef.maxItems}).`);
      }
      const defaults: Record<string, unknown> = {};
      for (const sf of targetDef.schema ?? []) defaults[sf.name] = sf.default ?? null;
      if (payload.defaults && typeof payload.defaults === 'object') Object.assign(defaults, payload.defaults);
      const afterKey = operation === 'repeater.add_between' && typeof payload.after_key === 'string' && payload.after_key !== '' ? payload.after_key : null;
      const res = this.repeaterEngine.add(items, defaults, afterKey);
      parent[repName] = res.items;
      serverMutations.push({ path: `${targetId}#${res.new_key}`, cause: 'reactive_callback', revision: nextRev, originating_intent: operation });
    } else if (operation === 'repeater.clone') {
      const res = this.repeaterEngine.cloneItem(items, String(payload.item_id ?? ''));
      parent[repName] = res.items;
      serverMutations.push({ path: `${targetId}#${res.new_key}`, cause: 'reactive_callback', revision: nextRev, originating_intent: operation });
    } else if (operation === 'repeater.delete') {
      const itemKey = String(payload.item_id ?? '');
      if (Object.keys(items).length <= (targetDef.minItems ?? 0)) {
        throw new ProtocolException('VALIDATION_FAILED', `Repeater '${repName}' cannot go below min_items.`);
      }
      parent[repName] = this.repeaterEngine.delete(items, itemKey, journal, targetId);
      serverMutations.push({ path: `${targetId}#${itemKey}`, cause: 'structural_removal', revision: nextRev, originating_intent: operation });
    } else if (operation === 'repeater.reorder') {
      const orderedKeys = Array.isArray(payload.ordered_keys) ? payload.ordered_keys.map(String) : [];
      parent[repName] = this.repeaterEngine.reorder(items, orderedKeys);
    }

    if (rootField.ancestorMutate) {
      const before = { ...form };
      form = rootField.ancestorMutate(form, journal);
      for (const k of Object.keys(form)) {
        const path = NodeId.field('form', k);
        if (!journal.isRemoved(path) && before[k] !== form[k] && k !== rootField.name) {
          serverMutations.push({ path, cause: 'reactive_callback', revision: nextRev, originating_intent: operation });
        }
      }
    }

    state.form = form;
    const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recId, state);
    const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      lastSnapshot: nextSnapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }

    return this.responseEnvelope({
      requestId,
      instanceId: instance.instanceId,
      revision: nextRev,
      syncMode: 'patch',
      patch,
      serverMutations,
    });
  }

  private async handleUploadGrant(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    targetId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.uploadService) {
      throw new ProtocolException('CAPABILITY_UNSUPPORTED', 'Storage quarantine service is not configured.');
    }
    const recId = typeof instance.state.record_id === 'string' ? instance.state.record_id : null;
    const [resource, mode] = this.resolveRoute(instance.routeId, recId);
    const ability = mode === 'create' ? 'create' : 'update';
    const record = recId ? await this.persistence.findScopedRecord(ctx, resource.slug, recId) : null;
    if (!(await this.policy.authorize(ctx, resource.slug, ability, record))) {
      throw new ProtocolException('FORBIDDEN', 'Forbidden.');
    }

    const fieldName = NodeId.extractFieldName(targetId);
    const field = resource.fields.find((f) => f.name === fieldName);
    if (!field || field.writable === false || field.readonly) {
      throw new ProtocolException('FORBIDDEN', `Upload target '${fieldName}' is not writable.`);
    }
    const form = (instance.state.form ?? {}) as Record<string, unknown>;
    if (field.visibleWhenAst && !ExprAst.evaluate(field.visibleWhenAst, form)) {
      throw new ProtocolException('FORBIDDEN', `Upload target '${fieldName}' is not visible.`);
    }

    const grant = await this.uploadService.initiateGrant(
      ctx,
      String(payload.filename ?? 'upload.bin'),
      Number(payload.declared_size ?? 0),
      String(payload.declared_mime ?? 'application/octet-stream'),
    );

    const state = structuredClone(instance.state) as Record<string, unknown>;
    const uploads = (state.uploads ?? {}) as Record<string, unknown>;
    uploads[String(grant.id)] = grant;
    state.uploads = uploads;

    const nextRev = instance.revision + 1;
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }

    return this.responseEnvelope({
      requestId,
      instanceId: instance.instanceId,
      revision: nextRev,
      syncMode: 'noop',
      effects: [{ effect_id: `grant-${String(grant.id)}`, type: 'event.dispatch', payload: { event: 'upload.granted', grant } }],
    });
  }

  private async handleUploadFinalize(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    payload: Record<string, unknown>,
    idempotencyKey: unknown,
  ): Promise<Record<string, unknown>> {
    if (!this.uploadService) {
      throw new ProtocolException('CAPABILITY_UNSUPPORTED', 'Storage quarantine service is not configured.');
    }
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8) {
      throw new ProtocolException('INVALID_PAYLOAD', 'upload.finalize requires idempotency_key (>= 8 chars).');
    }
    const recId = typeof instance.state.record_id === 'string' ? instance.state.record_id : null;
    const [resource] = this.resolveRoute(instance.routeId, recId);
    const grantId = String(payload.grant_id ?? '');
    const fencingToken = typeof payload.fencing_token === 'number' ? payload.fencing_token : null;
    const attached = await this.uploadService.finalize(ctx, grantId, idempotencyKey, resource.slug, recId ?? 'draft', fencingToken);

    const state = structuredClone(instance.state) as Record<string, unknown>;
    const uploads = (state.uploads ?? {}) as Record<string, unknown>;
    uploads[grantId] = attached;
    state.uploads = uploads;

    const nextRev = instance.revision + 1;
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }

    return this.responseEnvelope({
      requestId,
      instanceId: instance.instanceId,
      revision: nextRev,
      syncMode: 'noop',
      effects: [{ effect_id: `fin-${grantId}`, type: 'event.dispatch', payload: { event: 'upload.finalized', attachment: attached } }],
    });
  }

  private async handleTableQuery(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const [resource] = this.resolveRoute(instance.routeId, null);
    if (!(await this.policy.authorize(ctx, resource.slug, 'viewAny'))) {
      throw new ProtocolException('FORBIDDEN', 'Forbidden.');
    }

    const sortable = resource.sortableColumns ?? ['id'];
    const sort = typeof payload.sort === 'string' ? payload.sort : 'id';
    if (!sortable.includes(sort)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Invalid sort column: ${sort}`);
    }
    const dir = String(payload.direction ?? 'asc').toLowerCase();
    if (dir !== 'asc' && dir !== 'desc') {
      throw new ProtocolException('INVALID_PAYLOAD', 'Invalid sort direction.');
    }

    const prevTable = (instance.state.table ?? {}) as Record<string, unknown>;
    const perPage = Math.max(1, Math.min(100, Number(payload.per_page ?? 15)));
    const page = Math.max(1, Number(payload.page ?? 1));
    const search = typeof payload.search === 'string' ? payload.search : '';
    const trashed = typeof payload.trashed === 'string' ? payload.trashed : String(prevTable.trashed ?? 'without');
    if (!['without', 'with', 'only'].includes(trashed)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Invalid trashed filter: ${trashed}`);
    }

    const state = structuredClone(instance.state) as Record<string, unknown>;
    state.table = {
      search,
      sort,
      direction: dir,
      page,
      per_page: perPage,
      filters: payload.filters ?? prevTable.filters ?? {},
      query_builder: Object.prototype.hasOwnProperty.call(payload, 'query_builder')
        ? payload.query_builder
        : prevTable.query_builder ?? null,
      group_by: Object.prototype.hasOwnProperty.call(payload, 'group_by') ? payload.group_by : prevTable.group_by ?? null,
      trashed,
      visible_columns: Array.isArray(payload.visible_columns) ? payload.visible_columns.map(String) : prevTable.visible_columns ?? null,
      ...(prevTable.selected_ids !== undefined ? { selected_ids: prevTable.selected_ids } : {}),
      parent_id: payload.parent_id ?? prevTable.parent_id ?? null,
    };

    const nextRev = instance.revision + 1;
    const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, null, state);
    const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      lastSnapshot: nextSnapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }

    return this.responseEnvelope({
      requestId,
      instanceId: instance.instanceId,
      revision: nextRev,
      syncMode: 'patch',
      patch,
    });
  }

  private async handleTableSelect(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const selectedIds = Array.isArray(payload.selected_ids) ? payload.selected_ids.map(String) : [];
    const state = structuredClone(instance.state) as Record<string, unknown>;
    const tableState = (state.table && typeof state.table === 'object' ? state.table : {}) as Record<string, unknown>;
    tableState.selected_ids = selectedIds;
    state.table = tableState;

    const nextRev = instance.revision + 1;
    const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, null, state);
    const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      lastSnapshot: nextSnapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }
    return this.responseEnvelope({ requestId, instanceId: instance.instanceId, revision: nextRev, syncMode: 'patch', patch });
  }

  private async handleTableReorder(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const rel = this.persistence as unknown as RelationalPersistencePort;
    if (typeof rel.reorderRecords !== 'function' || !this.persistence.capabilities().supports('persistence.operations.bulk_reorder')) {
      throw new ProtocolException('CAPABILITY_UNSUPPORTED', 'Persistence adapter does not support bulk_reorder.');
    }
    const [resource] = this.resolveRoute(instance.routeId, null);
    if (!(await this.policy.authorize(ctx, resource.slug, 'update'))) {
      throw new ProtocolException('FORBIDDEN', 'Reorder permission denied.');
    }
    const orderedIds = Array.isArray(payload.ordered_ids) ? payload.ordered_ids.map(String) : [];
    if (orderedIds.length === 0) throw new ProtocolException('INVALID_PAYLOAD', 'ordered_ids cannot be empty.');
    const sortCol = typeof payload.sort_column === 'string' ? payload.sort_column : 'sort_order';

    await this.persistence.transaction(async () => {
      await rel.reorderRecords(ctx, resource.slug, orderedIds, sortCol);
    });

    const nextRev = instance.revision + 1;
    const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, null, instance.state);
    const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      lastSnapshot: nextSnapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }

    return this.responseEnvelope({
      requestId,
      instanceId: instance.instanceId,
      revision: nextRev,
      syncMode: 'patch',
      patch,
      effects: [{ effect_id: `eff-reorder-${nextRev}`, type: 'toast', payload: { title: `${resource.pluralLabel} reordered`, status: 'success' } }],
    });
  }

  private async handleSearchQuery(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const query = typeof payload.query === 'string' ? payload.query : '';
    const limit = Math.max(1, Math.min(20, Number(payload.limit_per_resource ?? 5)));
    let results = await this.globalSearch.search(ctx, this.panel, this.persistence, this.policy, query, limit);
    if (this.extensions) {
      results = this.extensions.dispatchHook('search.results', results);
    }

    const state = structuredClone(instance.state) as Record<string, unknown>;
    state.global_search = { query, results };
    const nextRev = instance.revision + 1;
    const recId = typeof state.record_id === 'string' ? state.record_id : null;
    const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recId, state);
    const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      lastSnapshot: nextSnapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }

    return this.responseEnvelope({
      requestId,
      instanceId: instance.instanceId,
      revision: nextRev,
      syncMode: 'patch',
      patch,
      effects: [{ effect_id: `eff-search-${nextRev}`, type: 'event.dispatch', payload: { event: 'search.results', results } }],
    });
  }

  private async handleActionMount(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    targetId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const recId = typeof instance.state.record_id === 'string' ? instance.state.record_id : null;
    const [resource] = this.resolveRoute(instance.routeId, recId);
    const resolved = this.resolveCustomAction(resource, targetId, typeof payload.record_id === 'string' ? payload.record_id : recId);
    if (!resolved) throw new ProtocolException('NOT_FOUND', `Unknown action for mount: ${targetId}`);
    const [actionDef, actionRecId] = resolved;
    if (payload.mounted_from_url === true && !actionDef.allowUrlMount) {
      throw new ProtocolException('FORBIDDEN', `Action '${actionDef.name}' may not be mounted from URL.`);
    }
    const existingRec = actionRecId ? await this.persistence.findScopedRecord(ctx, resource.slug, actionRecId) : null;
    if (actionRecId && !existingRec) throw new ProtocolException('NOT_FOUND', 'Record not found.');
    let allowed = await this.policy.authorize(ctx, resource.slug, actionDef.ability, existingRec);
    if (allowed && actionDef.authorizeFn) allowed = await actionDef.authorizeFn(ctx, existingRec);
    if (!allowed) throw new ProtocolException('FORBIDDEN', `Action '${actionDef.name}' mount unauthorized.`);

    let initialData = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
    if (actionDef.mountUsing) initialData = actionDef.mountUsing(initialData, existingRec, ctx);

    const modalId = `mdl-${randomHex(6)}`;
    const state = structuredClone(instance.state) as Record<string, unknown>;
    const stack = Array.isArray(state.mounted_actions) ? [...(state.mounted_actions as Array<Record<string, unknown>>)] : [];
    stack.push({
      modal_id: modalId,
      target_id: targetId,
      name: actionDef.name,
      label: actionDef.label,
      modal_type: actionDef.modalType ?? 'dialog',
      requires_confirmation: actionDef.requiresConfirmation ?? false,
      record_id: actionRecId,
      step_index: 0,
      step_count: (actionDef.steps ?? []).length,
      data: initialData,
    });
    state.mounted_actions = stack;

    const nextRev = instance.revision + 1;
    const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recId, state);
    const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      lastSnapshot: nextSnapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }

    return this.responseEnvelope({
      requestId,
      instanceId: instance.instanceId,
      revision: nextRev,
      syncMode: 'patch',
      patch,
      effects: [{ effect_id: `mopen-${modalId}`, type: 'modal.open', payload: { modal_id: modalId, modal_type: actionDef.modalType ?? 'dialog', label: actionDef.label } }],
    });
  }

  private async handleActionStep(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const state = structuredClone(instance.state) as Record<string, unknown>;
    const stack = Array.isArray(state.mounted_actions) ? (state.mounted_actions as Array<Record<string, unknown>>) : [];
    if (stack.length === 0) throw new ProtocolException('NOT_FOUND', 'No mounted modal action.');
    const topIdx = stack.length - 1;
    const top = stack[topIdx]!;
    const recId = typeof state.record_id === 'string' ? state.record_id : null;
    const [resource] = this.resolveRoute(instance.routeId, recId);
    const resolved = this.resolveCustomAction(resource, String(top.target_id), (top.record_id as string | null) ?? recId);
    if (!resolved) throw new ProtocolException('NOT_FOUND', 'Mounted action definition missing.');
    const [actionDef] = resolved;

    const merged = { ...(top.data as Record<string, unknown>), ...((payload.data as Record<string, unknown>) ?? {}) };
    const curStep = Number(top.step_index ?? 0);
    const dir = String(payload.direction ?? 'next').toLowerCase();
    const steps = actionDef.steps ?? [];
    if (dir === 'next' && steps[curStep]) {
      const errors = await this.validateFieldsList(ctx, steps[curStep]!.fields, merged);
      if (Object.keys(errors).length > 0) {
        return this.responseEnvelope({
          requestId,
          instanceId: instance.instanceId,
          revision: instance.revision,
          syncMode: 'noop',
          validationErrors: errors,
        });
      }
    }

    top.step_index = dir === 'prev' ? Math.max(0, curStep - 1) : Math.min(Math.max(0, steps.length - 1), curStep + 1);
    top.data = merged;
    const nextRev = instance.revision + 1;
    const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recId, state);
    const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      lastSnapshot: nextSnapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }
    return this.responseEnvelope({ requestId, instanceId: instance.instanceId, revision: nextRev, syncMode: 'patch', patch });
  }

  private async handleActionCancel(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    const state = structuredClone(instance.state) as Record<string, unknown>;
    const stack = Array.isArray(state.mounted_actions) ? (state.mounted_actions as Array<Record<string, unknown>>) : [];
    if (stack.length === 0) throw new ProtocolException('NOT_FOUND', 'No mounted action to cancel.');
    const popped = stack.pop()!;
    const recId = typeof state.record_id === 'string' ? state.record_id : null;

    const nextRev = instance.revision + 1;
    const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recId, state);
    const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
    const nextInstance: PanelInstance = {
      ...instance,
      revision: nextRev,
      state,
      lastSnapshot: nextSnapshot,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    };
    if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, nextInstance))) {
      throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
    }
    return this.responseEnvelope({
      requestId,
      instanceId: instance.instanceId,
      revision: nextRev,
      syncMode: 'patch',
      patch,
      effects: [{ effect_id: `mclose-${String(popped.modal_id)}`, type: 'modal.close', payload: { modal_id: popped.modal_id } }],
    });
  }

  private async handleActionCall(
    ctx: RequestContext,
    instance: PanelInstance,
    requestId: string,
    targetId: string,
    payload: Record<string, unknown>,
    idempotencyKey: unknown,
  ): Promise<Record<string, unknown>> {
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8) {
      throw new ProtocolException('INVALID_PAYLOAD', 'Mutating action.call requires idempotency_key (>= 8 chars).');
    }

    const scopeKey = [this.panel.id, ctx.tenant?.id ?? 'global', ctx.principal!.id, targetId].join(':');
    const payloadHash = PayloadGuard.canonicalHash({ target_id: targetId, payload });

    if (targetId === 'panel/tenant-menu/switch') {
      const txOut = await this.persistence.transaction(async () => {
        const lookup = await this.idempotency.acquireOrReplay(scopeKey, idempotencyKey, payloadHash);
        if (lookup.status === 'payload_mismatch') {
          throw new ProtocolException('IDEMPOTENCY_PAYLOAD_MISMATCH', 'Idempotency key reused with different payload.');
        }
        if (lookup.status === 'committed' && lookup.outcome) {
          return { __replayed: true, outcome: lookup.outcome, nextInstance: null as PanelInstance | null };
        }
        const slug = typeof payload.target_tenant_slug === 'string' ? payload.target_tenant_slug : '';
        const idVal = typeof payload.target_tenant_id === 'string' ? payload.target_tenant_id : '';
        const dir = this.persistence as unknown as TenantDirectoryPort;
        const targetTenant = typeof dir.findTenantBySlug === 'function'
          ? (slug ? await dir.findTenantBySlug(slug) : idVal ? await dir.findTenantById(idVal) : null)
          : null;
        if (!targetTenant) throw new ProtocolException('NOT_FOUND', 'Target tenant not found.');
        if (!(await this.policy.canAccessTenant(ctx, targetTenant.id))) {
          throw new ProtocolException('FORBIDDEN', 'Access to target tenant denied.');
        }

        const state = structuredClone(instance.state) as Record<string, unknown>;
        state.invalidated_tenant_switch = true;
        const nextRev = instance.revision + 1;
        const nextInstance: PanelInstance = {
          ...instance,
          revision: nextRev,
          state,
          expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
        };
        const prefix = (this.panel.routePrefix ?? '/admin').replace(/\/$/, '');
        const redirectUrl = `${prefix}/team/${targetTenant.slug}`;
        const out = this.responseEnvelope({
          requestId,
          instanceId: instance.instanceId,
          revision: nextRev,
          syncMode: 'noop',
          effects: [{ effect_id: `eff-${payloadHash.slice(0, 12)}`, type: 'redirect', payload: { url: redirectUrl, tenant_id: targetTenant.id, tenant_slug: targetTenant.slug } }],
        });
        await this.idempotency.commitOutcome(scopeKey, idempotencyKey, nextRev, out);
        return { __replayed: false, outcome: out, nextInstance };
      });
      if (txOut.__replayed) {
        return { ...txOut.outcome, request_id: requestId };
      }
      if (txOut.nextInstance && !(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, txOut.nextInstance))) {
        throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
      }
      return txOut.outcome;
    }

    const recordId = typeof instance.state.record_id === 'string' ? instance.state.record_id : null;
    const [resource, mode] = this.resolveRoute(instance.routeId, recordId);

    const txResult = await this.persistence.transaction(async (): Promise<{
      __replayed: boolean;
      outcome: Record<string, unknown>;
      nextInstance: PanelInstance | null;
    }> => {
      const lookup = await this.idempotency.acquireOrReplay(scopeKey, idempotencyKey, payloadHash);
      if (lookup.status === 'payload_mismatch') {
        throw new ProtocolException('IDEMPOTENCY_PAYLOAD_MISMATCH', 'Idempotency key reused with different payload.');
      }
      if (lookup.status === 'committed' && lookup.outcome) {
        return { __replayed: true, outcome: lookup.outcome, nextInstance: null };
      }

      if (targetId === 'page/actions/create') {
        if (!(await this.policy.authorize(ctx, resource.slug, 'create'))) {
          throw new ProtocolException('FORBIDDEN', 'Create permission denied.');
        }
        const rawData = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
        const writableNames = resource.fields.filter((f) => f.writable !== false && !f.readonly).map((f) => f.name);
        let filtered = this.policy.filterWritable(ctx, resource.slug, rawData, writableNames);
        const [normData, parseErrors] = this.normalizeLocalizedInputs(ctx, resource, filtered);
        const [valData, valErrors] = await this.validateResourceInput(ctx, resource, normData);
        const errors = this.mergeErrors(parseErrors, valErrors);
        if (Object.keys(errors).length > 0) {
          const out = this.responseEnvelope({ requestId, instanceId: instance.instanceId, revision: instance.revision, syncMode: 'noop', validationErrors: errors });
          await this.idempotency.commitOutcome(scopeKey, idempotencyKey, instance.revision, out);
          return { __replayed: false, outcome: out, nextInstance: null };
        }
        filtered = this.preparePersistPayload(resource, valData);
        if (resource.mutateBeforePersist) filtered = resource.mutateBeforePersist(filtered, ctx, 'create');
        const created = await this.persistence.createRecord(ctx, resource.slug, filtered);
        const effectId = `eff-${payloadHash.slice(0, 12)}`;
        if (this.outbox) await this.outbox.enqueue(ctx, effectId, `${resource.slug}.created`, { record_id: created.id });

        const nextRev = instance.revision + 1;
        const state = structuredClone(instance.state) as Record<string, unknown>;
        state.record_id = created.id;
        state.form = created;
        const nextSnapshot = await this.buildSnapshot(ctx, `${resource.slug}.edit`, String(created.id), state);
        const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
        const nextInstance: PanelInstance = {
          ...instance,
          routeId: `${resource.slug}.edit`,
          revision: nextRev,
          state,
          lastSnapshot: nextSnapshot,
          expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
        };
        const out = this.responseEnvelope({
          requestId,
          instanceId: instance.instanceId,
          revision: nextRev,
          syncMode: 'patch',
          patch,
          effects: [
            { effect_id: effectId, type: 'toast', payload: { title: `${resource.label} created`, status: 'success' } },
            { effect_id: `red-${payloadHash.slice(0, 12)}`, type: 'redirect', payload: { route_id: `${resource.slug}.edit`, record_id: created.id } },
          ],
        });
        await this.idempotency.commitOutcome(scopeKey, idempotencyKey, Number(created.version ?? 1), out);
        return { __replayed: false, outcome: out, nextInstance };
      }

      if (targetId === 'page/actions/save') {
        if (!recordId) throw new ProtocolException('NOT_FOUND', 'No record bound to instance.');
        const existing = await this.persistence.findScopedRecord(ctx, resource.slug, recordId);
        if (!existing) throw new ProtocolException('NOT_FOUND', 'Record not found.');
        if (!(await this.policy.authorize(ctx, resource.slug, 'update', existing))) {
          throw new ProtocolException('FORBIDDEN', 'Update permission denied.');
        }
        const rawData = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
        const writableNames = resource.fields.filter((f) => f.writable !== false && !f.readonly).map((f) => f.name);
        let filtered = this.policy.filterWritable(ctx, resource.slug, rawData, writableNames);
        const [normData, parseErrors] = this.normalizeLocalizedInputs(ctx, resource, filtered);
        const merged = { ...existing, ...normData };
        const [valMerged, valErrors] = await this.validateResourceInput(ctx, resource, merged);
        const errors = this.mergeErrors(parseErrors, valErrors);
        if (Object.keys(errors).length > 0) {
          const out = this.responseEnvelope({ requestId, instanceId: instance.instanceId, revision: instance.revision, syncMode: 'noop', validationErrors: errors });
          await this.idempotency.commitOutcome(scopeKey, idempotencyKey, Number(existing.version ?? 1), out);
          return { __replayed: false, outcome: out, nextInstance: null };
        }
        filtered = { ...normData };
        for (const f of resource.fields) {
          if (f.type === 'richtext' && Object.prototype.hasOwnProperty.call(filtered, f.name) && valMerged[f.name] !== undefined) {
            filtered[f.name] = valMerged[f.name];
          }
        }
        filtered = this.preparePersistPayload(resource, filtered);
        if (resource.mutateBeforePersist) filtered = resource.mutateBeforePersist(filtered, ctx, 'edit');
        const expectedVersion = Number(existing.version ?? 1);
        const updated = await this.persistence.updateRecordOptimistic(ctx, resource.slug, recordId, expectedVersion, filtered);
        if (!updated) throw new ProtocolException('REVISION_CONFLICT', 'Database record version conflict.');

        const effectId = `eff-${payloadHash.slice(0, 12)}`;
        if (this.outbox) await this.outbox.enqueue(ctx, effectId, `${resource.slug}.updated`, { record_id: recordId, version: updated.version ?? expectedVersion + 1 });

        const nextRev = instance.revision + 1;
        const state = structuredClone(instance.state) as Record<string, unknown>;
        state.form = updated;
        const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recordId, state);
        const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
        const nextInstance: PanelInstance = {
          ...instance,
          revision: nextRev,
          state,
          lastSnapshot: nextSnapshot,
          expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
        };
        const out = this.responseEnvelope({
          requestId,
          instanceId: instance.instanceId,
          revision: nextRev,
          syncMode: 'patch',
          patch,
          effects: [{ effect_id: effectId, type: 'toast', payload: { title: `${resource.label} saved`, status: 'success' } }],
        });
        await this.idempotency.commitOutcome(scopeKey, idempotencyKey, Number(updated.version ?? 1), out);
        return { __replayed: false, outcome: out, nextInstance };
      }

      if (targetId === 'page/actions/delete' || targetId.startsWith('table/rows/delete#')) {
        const targetRecordId = targetId.startsWith('table/rows/delete#')
          ? targetId.slice('table/rows/delete#'.length)
          : (recordId ?? String(payload.record_id ?? ''));
        const existing = await this.persistence.findScopedRecord(ctx, resource.slug, targetRecordId);
        if (!existing) throw new ProtocolException('NOT_FOUND', 'Record not found.');
        if (!(await this.policy.authorize(ctx, resource.slug, 'delete', existing))) {
          throw new ProtocolException('FORBIDDEN', 'Delete permission denied.');
        }
        const soft = this.persistence as unknown as SoftDeletePersistencePort;
        if (resource.softDeletes && typeof soft.softDeleteRecord === 'function') {
          await soft.softDeleteRecord(ctx, resource.slug, targetRecordId);
        } else {
          await this.persistence.deleteRecord(ctx, resource.slug, targetRecordId);
        }
        const effectId = `eff-${payloadHash.slice(0, 12)}`;
        if (this.outbox) await this.outbox.enqueue(ctx, effectId, `${resource.slug}.deleted`, { record_id: targetRecordId });

        const nextRev = instance.revision + 1;
        const nextRoute = mode === 'list' ? instance.routeId : `${resource.slug}.list`;
        const nextSnapshot = await this.buildSnapshot(ctx, nextRoute, null, instance.state);
        const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
        const nextInstance: PanelInstance = {
          ...instance,
          routeId: nextRoute,
          revision: nextRev,
          lastSnapshot: nextSnapshot,
          expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
        };
        const out = this.responseEnvelope({
          requestId,
          instanceId: instance.instanceId,
          revision: nextRev,
          syncMode: 'patch',
          patch,
          effects: [{ effect_id: effectId, type: 'toast', payload: { title: `${resource.label} deleted`, status: 'success' } }],
        });
        await this.idempotency.commitOutcome(scopeKey, idempotencyKey, 1, out);
        return { __replayed: false, outcome: out, nextInstance };
      }

      if (targetId === 'page/actions/restore' || targetId.startsWith('table/rows/restore#') ||
          targetId === 'page/actions/force_delete' || targetId.startsWith('table/rows/force_delete#') ||
          targetId === 'page/actions/replicate' || targetId.startsWith('table/rows/replicate#')) {
        const soft = this.persistence as unknown as SoftDeletePersistencePort;
        if (typeof soft.findScopedRecordIncludingTrashed !== 'function') {
          throw new ProtocolException('CAPABILITY_UNSUPPORTED', 'SoftDeletePersistencePort unsupported.');
        }
        const opKind = targetId.includes('restore') ? 'restore' : targetId.includes('force_delete') ? 'force_delete' : 'replicate';
        const prefix = opKind === 'restore' ? 'table/rows/restore#' : opKind === 'force_delete' ? 'table/rows/force_delete#' : 'table/rows/replicate#';
        const targetRecordId = targetId.startsWith(prefix) ? targetId.slice(prefix.length) : (recordId ?? String(payload.record_id ?? ''));
        const existing = await soft.findScopedRecordIncludingTrashed(ctx, resource.slug, targetRecordId);
        if (!existing) throw new ProtocolException('NOT_FOUND', 'Record not found.');
        const ability = opKind === 'force_delete' ? 'forceDelete' : opKind;
        if (!(await this.policy.authorize(ctx, resource.slug, ability, existing))) {
          throw new ProtocolException('FORBIDDEN', `${ability} permission denied.`);
        }
        let extraEffect: Record<string, unknown> = {};
        if (opKind === 'restore') {
          await soft.restoreRecord(ctx, resource.slug, targetRecordId);
        } else if (opKind === 'force_delete') {
          await soft.forceDeleteRecord(ctx, resource.slug, targetRecordId);
        } else {
          const writableNames = resource.fields.filter((f) => f.writable !== false && !f.readonly).map((f) => f.name);
          const overrides = payload.overrides && typeof payload.overrides === 'object' ? this.policy.filterWritable(ctx, resource.slug, payload.overrides as Record<string, unknown>, writableNames) : {};
          const replicated = await soft.replicateRecord(ctx, resource.slug, targetRecordId, overrides);
          if (!replicated) throw new ProtocolException('NOT_FOUND', 'Replication failed.');
          extraEffect = { record_id: replicated.id };
        }
        const nextRev = instance.revision + 1;
        const nextRoute = opKind === 'force_delete' && mode !== 'list' ? `${resource.slug}.list` : instance.routeId;
        const nextSnapshot = await this.buildSnapshot(ctx, nextRoute, opKind === 'force_delete' ? null : recordId, instance.state);
        const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
        const nextInstance: PanelInstance = { ...instance, routeId: nextRoute, revision: nextRev, lastSnapshot: nextSnapshot, expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS };
        const out = this.responseEnvelope({
          requestId, instanceId: instance.instanceId, revision: nextRev, syncMode: 'patch', patch,
          effects: [{ effect_id: `eff-${payloadHash.slice(0, 12)}`, type: 'toast', payload: { title: `${resource.label} ${opKind}`, status: 'success', ...extraEffect } }],
        });
        await this.idempotency.commitOutcome(scopeKey, idempotencyKey, 1, out);
        return { __replayed: false, outcome: out, nextInstance };
      }

      const relMatch = /^relations\/([^/]+)\/actions\/(attach|detach|associate|dissociate)$/.exec(targetId);
      if (relMatch) {
        const rel = this.persistence as unknown as RelationalPersistencePort;
        if (typeof rel.attachPivot !== 'function') throw new ProtocolException('CAPABILITY_UNSUPPORTED', 'Relational operations unsupported.');
        const relName = relMatch[1]!;
        const relOp = relMatch[2]!;
        const relCfg = (resource.relationManagers ?? []).find((rm) => rm.name === relName);
        if (!relCfg) throw new ProtocolException('NOT_FOUND', `Unknown relation manager: ${relName}`);
        if (!recordId) throw new ProtocolException('NOT_FOUND', 'Relation manager requires bound parent record.');
        const parentRec = await this.persistence.findScopedRecord(ctx, resource.slug, recordId);
        if (!parentRec) throw new ProtocolException('NOT_FOUND', 'Parent record not found.');
        if (!(await this.policy.authorize(ctx, resource.slug, 'update', parentRec))) {
          throw new ProtocolException('FORBIDDEN', 'Relation update denied.');
        }
        const relRecId = String(payload.record_id ?? '');
        const relRes = String(relCfg.related_resource ?? relName);
        let toastMsg = 'Attached';
        if (relOp === 'attach') {
          if (!(await this.persistence.existsScoped(ctx, relRes, relRecId))) {
            throw new ProtocolException('VALIDATION_FAILED', 'Target related record unauthorized or missing in tenant.');
          }
          await rel.attachPivot(ctx, String(relCfg.pivot_table), String(relCfg.parent_column), recordId, String(relCfg.related_column), relRecId, (payload.pivot as Record<string, unknown>) ?? {});
        } else if (relOp === 'detach') {
          await rel.detachPivot(ctx, String(relCfg.pivot_table), String(relCfg.parent_column), recordId, String(relCfg.related_column), relRecId);
          toastMsg = 'Detached';
        } else if (relOp === 'associate') {
          if (!(await this.persistence.existsScoped(ctx, relRes, relRecId))) throw new ProtocolException('VALIDATION_FAILED', 'Target related record unauthorized.');
          await rel.associateRecord(ctx, relRes, relRecId, String(relCfg.foreign_key), recordId);
          toastMsg = 'Associated';
        } else {
          await rel.associateRecord(ctx, relRes, relRecId, String(relCfg.foreign_key), null);
          toastMsg = 'Dissociated';
        }
        const nextRev = instance.revision + 1;
        const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recordId, instance.state);
        const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
        const nextInstance: PanelInstance = { ...instance, revision: nextRev, lastSnapshot: nextSnapshot, expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS };
        const out = this.responseEnvelope({
          requestId, instanceId: instance.instanceId, revision: nextRev, syncMode: 'patch', patch,
          effects: [{ effect_id: `eff-${payloadHash.slice(0, 12)}`, type: 'toast', payload: { title: toastMsg, status: 'success' } }],
        });
        await this.idempotency.commitOutcome(scopeKey, idempotencyKey, 1, out);
        return { __replayed: false, outcome: out, nextInstance };
      }

      const bulkMatch = /^([^/]+)\/table\/bulk\/([^/]+)$/.exec(targetId);
      if (bulkMatch && bulkMatch[1] === resource.slug) {
        const bulkDef = (resource.bulkActions ?? []).find((a) => a.name === bulkMatch[2]);
        if (!bulkDef) throw new ProtocolException('NOT_FOUND', `Unknown bulk action: ${bulkMatch[2]}`);
        const rawIds = Array.isArray(payload.selected_ids) ? payload.selected_ids.map(String) : [];
        const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
        const succeededIds: string[] = [];
        const deniedIds: string[] = [];
        const failedIds: string[] = [];
        for (const selId of rawIds) {
          const rec = await this.persistence.findScopedRecord(ctx, resource.slug, selId);
          if (!rec) {
            deniedIds.push(selId);
            continue;
          }
          let allowed = await this.policy.authorize(ctx, resource.slug, bulkDef.ability, rec);
          if (allowed && bulkDef.authorizeFn) allowed = await bulkDef.authorizeFn(ctx, rec);
          if (!allowed) {
            deniedIds.push(selId);
            continue;
          }
          try {
            if (bulkDef.handler) await bulkDef.handler(data, { ctx, record: rec, persistence: this.persistence });
            succeededIds.push(selId);
          } catch {
            failedIds.push(selId);
          }
        }
        const state = structuredClone(instance.state) as Record<string, unknown>;
        if (bulkDef.deselectRecordsAfterCompletion !== false) {
          const tableState = (state.table && typeof state.table === 'object' ? state.table : {}) as Record<string, unknown>;
          const curSel = Array.isArray(tableState.selected_ids) ? tableState.selected_ids.map(String) : rawIds;
          tableState.selected_ids = curSel.filter((id) => !succeededIds.includes(id));
          state.table = tableState;
        }
        const summaryTitle = `${bulkDef.successTitle ?? bulkDef.label} ${succeededIds.length} of ${rawIds.length} selected records`;
        const nextRev = instance.revision + 1;
        const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recordId, state);
        const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
        const nextInstance: PanelInstance = { ...instance, revision: nextRev, state, lastSnapshot: nextSnapshot, expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS };
        const out = this.responseEnvelope({
          requestId, instanceId: instance.instanceId, revision: nextRev, syncMode: 'patch', patch,
          effects: [{
            effect_id: `eff-${payloadHash.slice(0, 12)}`,
            type: 'toast',
            payload: { title: summaryTitle, status: deniedIds.length > 0 || failedIds.length > 0 ? 'warning' : 'success', succeeded_ids: succeededIds, denied_ids: deniedIds, failed_ids: failedIds },
          }],
        });
        await this.idempotency.commitOutcome(scopeKey, idempotencyKey, 1, out);
        return { __replayed: false, outcome: out, nextInstance };
      }

      const custom = this.resolveCustomAction(resource, targetId, recordId);
      if (custom) {
        const [actionDef, actionRecId] = custom;
        const existingRec = actionRecId ? await this.persistence.findScopedRecord(ctx, resource.slug, actionRecId) : null;
        if (actionRecId && !existingRec) throw new ProtocolException('NOT_FOUND', 'Record not found.');
        let allowed = await this.policy.authorize(ctx, resource.slug, actionDef.ability, existingRec);
        if (allowed && actionDef.authorizeFn) allowed = await actionDef.authorizeFn(ctx, existingRec);
        if (!allowed) throw new ProtocolException('FORBIDDEN', `Action '${actionDef.name}' unauthorized.`);

        const submitted = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
        const allFields = [...(actionDef.formSchema ?? []), ...(actionDef.steps ?? []).flatMap((s) => s.fields)];
        const valErrors = await this.validateFieldsList(ctx, allFields, submitted);
        if (Object.keys(valErrors).length > 0) {
          const out = this.responseEnvelope({ requestId, instanceId: instance.instanceId, revision: instance.revision, syncMode: 'noop', validationErrors: valErrors });
          await this.idempotency.commitOutcome(scopeKey, idempotencyKey, instance.revision, out);
          return { __replayed: false, outcome: out, nextInstance: null };
        }

        const effects: Array<Record<string, unknown>> = [];
        const state = structuredClone(instance.state) as Record<string, unknown>;
        const stack = Array.isArray(state.mounted_actions) ? [...(state.mounted_actions as Array<Record<string, unknown>>)] : [];
        try {
          const resPayload = actionDef.handler ? await actionDef.handler(submitted, { ctx, record: existingRec, persistence: this.persistence }) : {};
          if (stack.length > 0 && stack[stack.length - 1]!.target_id === targetId) {
            const popped = stack.pop()!;
            state.mounted_actions = stack;
            effects.push({ effect_id: `mclose-${String(popped.modal_id)}`, type: 'modal.close', payload: { modal_id: popped.modal_id } });
          }
          effects.push({ effect_id: `eff-${payloadHash.slice(0, 12)}`, type: 'toast', payload: { title: actionDef.successTitle ?? `${actionDef.label} completed`, status: 'success', result: resPayload } });
        } catch (err) {
          if (err instanceof ActionHaltException) {
            const out = this.responseEnvelope({
              requestId, instanceId: instance.instanceId, revision: instance.revision, syncMode: 'noop', validationErrors: err.validationErrors,
              effects: [{ effect_id: `halt-${payloadHash.slice(0, 12)}`, type: 'toast', payload: { title: err.message, status: 'warning' } }],
            });
            await this.idempotency.commitOutcome(scopeKey, idempotencyKey, instance.revision, out);
            return { __replayed: false, outcome: out, nextInstance: null };
          }
          if (err instanceof ActionCancelException) {
            if (stack.length > 0) {
              const popped = stack.pop()!;
              state.mounted_actions = stack;
              effects.push({ effect_id: `mcancel-${String(popped.modal_id)}`, type: 'modal.close', payload: { modal_id: popped.modal_id } });
            }
          } else {
            throw err;
          }
        }
        const nextRev = instance.revision + 1;
        const nextSnapshot = await this.buildSnapshot(ctx, instance.routeId, recordId, state);
        const patch = JsonPatch.diff(instance.lastSnapshot, nextSnapshot);
        const nextInstance: PanelInstance = { ...instance, revision: nextRev, state, lastSnapshot: nextSnapshot, expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS };
        const out = this.responseEnvelope({ requestId, instanceId: instance.instanceId, revision: nextRev, syncMode: 'patch', patch, effects });
        await this.idempotency.commitOutcome(scopeKey, idempotencyKey, 1, out);
        return { __replayed: false, outcome: out, nextInstance };
      }

      throw new ProtocolException('INVALID_PAYLOAD', `Unknown action target: ${targetId}`);
    });

    if (txResult.__replayed) {
      const replayed: Record<string, unknown> = { ...txResult.outcome, request_id: requestId };
      const targetRev = Number(replayed.revision ?? 0);
      if (targetRev > instance.revision) {
        await this.reconcileStateAfterCrash(ctx, instance, replayed, targetRev);
      }
      return replayed;
    }

    if (txResult.nextInstance) {
      if (this.afterDbCommitHook) await this.afterDbCommitHook(txResult.outcome);
      if (!(await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, txResult.nextInstance))) {
        throw new ProtocolException('REVISION_CONFLICT', 'Concurrent modification detected.');
      }
    }
    return txResult.outcome;
  }

  private async reconcileStateAfterCrash(
    ctx: RequestContext,
    instance: PanelInstance,
    replayed: Record<string, unknown>,
    targetRev: number,
  ): Promise<void> {
    const ops = Array.isArray(replayed.patch) ? (replayed.patch as Rfc6902Op[]) : [];
    const reconciledSnap = ops.length > 0 ? JsonPatch.apply(instance.lastSnapshot, ops) : instance.lastSnapshot;
    const nextRoute = String(reconciledSnap.route_id ?? instance.routeId);
    const nextState = structuredClone(instance.state) as Record<string, unknown>;
    const recId = (reconciledSnap.resource as Record<string, unknown> | undefined)?.record_id;
    if (typeof recId === 'string' && recId !== '') {
      nextState.record_id = recId;
      const [res] = this.resolveRoute(nextRoute, recId);
      const fresh = await this.persistence.findScopedRecord(ctx, res.slug, recId);
      if (fresh) nextState.form = fresh;
    } else if (nextRoute !== instance.routeId) {
      delete nextState.record_id;
    }
    await this.stateStore.compareAndSwap(instance.instanceId, instance.revision, {
      ...instance,
      routeId: nextRoute,
      revision: targetRev,
      state: nextState,
      lastSnapshot: reconciledSnap,
      expiresAtEpochMs: ctx.clock.nowMillis() + PanelDispatcher.INSTANCE_TTL_MS,
    });
  }

  private resolveCustomAction(resource: ResourceDefinition, targetId: string, boundRecordId: string | null): [ActionDefinition, string | null] | null {
    const m1 = /^page\/actions\/([^/#]+)$/.exec(targetId);
    if (m1) {
      const d = (resource.actions ?? []).find((a) => a.name === m1[1]);
      return d ? [d, boundRecordId] : null;
    }
    const m2 = /^(?:[^/]+\/)?table\/rows\/([^/#]+)#(.+)$/.exec(targetId);
    if (m2) {
      const d = (resource.actions ?? []).find((a) => a.name === m2[1]);
      return d ? [d, m2[2]!] : null;
    }
    const m3 = /^modal\/actions\/([^/#]+)$/.exec(targetId);
    if (m3) {
      const d = (resource.actions ?? []).find((a) => a.name === m3[1]);
      return d ? [d, boundRecordId] : null;
    }
    return null;
  }

  private async validateFieldsList(ctx: RequestContext, fields: FieldDefinition[], data: Record<string, unknown>): Promise<Record<string, string[]>> {
    const [, errors] = await this.validateResourceInput(ctx, { slug: 'action', label: 'Action', pluralLabel: 'Actions', table: 'actions', fields, columns: [] }, data);
    return errors;
  }

  private normalizeLocalizedInputs(ctx: RequestContext, resource: ResourceDefinition, data: Record<string, unknown>): [Record<string, unknown>, Record<string, string[]>] {
    const copy = { ...data };
    const errors: Record<string, string[]> = {};
    for (const f of resource.fields) {
      if (f.type !== 'decimal' || !Object.prototype.hasOwnProperty.call(copy, f.name)) continue;
      const v = copy[f.name];
      if (v === null || v === undefined || v === '') continue;
      try {
        copy[f.name] = this.inputParser.parseDecimal(v, ctx);
      } catch (e) {
        errors[`data.${f.name}`] = [e instanceof Error ? e.message : String(e)];
      }
    }
    return [copy, errors];
  }

  private async validateResourceInput(
    ctx: RequestContext,
    resource: ResourceDefinition,
    data: Record<string, unknown>,
  ): Promise<[Record<string, unknown>, Record<string, string[]>]> {
    const copy = { ...data };
    const errors: Record<string, string[]> = {};
    const addErr = (k: string, msg: string) => {
      errors[k] = errors[k] ?? [];
      errors[k]!.push(msg);
    };

    for (const field of resource.fields) {
      if (field.writable === false || field.readonly) continue;
      if (field.visibleWhenAst && !ExprAst.evaluate(field.visibleWhenAst, copy)) continue;
      if (field.disabledWhenAst && ExprAst.evaluate(field.disabledWhenAst, copy)) continue;

      const isRequired = Boolean(field.required) || (field.requiredWhenAst ? ExprAst.evaluate(field.requiredWhenAst, copy) : false);
      const val = copy[field.name];
      if (isRequired && (val === null || val === undefined || val === '' || (Array.isArray(val) && val.length === 0 && (field.type === 'repeater' || field.type === 'builder')))) {
        addErr(`data.${field.name}`, `${field.label} is required.`);
        continue;
      }
      if (val === null || val === undefined || val === '') continue;

      if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(val))) {
        addErr(`data.${field.name}`, `${field.label} must be a valid email address.`);
      }
      if (field.type === 'decimal' && !/^-?[0-9]+(?:\.[0-9]+)?$/.test(String(val))) {
        addErr(`data.${field.name}`, `${field.label} must be a valid decimal number.`);
      }
      if (field.options && !Object.prototype.hasOwnProperty.call(field.options, String(val))) {
        addErr(`data.${field.name}`, `The selected ${field.label} is invalid.`);
      }
      if (field.optionsResource && !(await this.persistence.existsScoped(ctx, field.optionsResource, String(val)))) {
        addErr(`data.${field.name}`, `The selected ${field.label} is invalid.`);
      }
      if (field.type === 'richtext') {
        let doc: unknown = val;
        if (typeof val === 'string') {
          try {
            doc = JSON.parse(val);
          } catch {
            doc = null;
          }
        }
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
          addErr(`data.${field.name}`, `${field.label} must be a structured rich-text document.`);
        } else {
          try {
            copy[field.name] = await this.richTextProcessor.sanitizeAndVerify(ctx, doc as Record<string, unknown>);
          } catch (e) {
            addErr(`data.${field.name}`, e instanceof Error ? e.message : String(e));
          }
        }
      }
      if (field.type === 'repeater' && Array.isArray(val)) {
        if (val.length < (field.minItems ?? 0)) addErr(`data.${field.name}`, `${field.label} requires at least ${field.minItems} item(s).`);
        if (field.maxItems !== null && field.maxItems !== undefined && val.length > field.maxItems) addErr(`data.${field.name}`, `${field.label} allows at most ${field.maxItems} item(s).`);
      }
      if (field.type === 'builder' && Array.isArray(val)) {
        val.forEach((blk, idx) => {
          const bType = blk && typeof blk === 'object' ? String((blk as Record<string, unknown>).type ?? '') : '';
          if (!bType || !field.blocks || !Object.prototype.hasOwnProperty.call(field.blocks, bType)) {
            addErr(`data.${field.name}.${idx}`, `Unsupported builder block type: ${bType}`);
          }
        });
      }
    }
    return [copy, errors];
  }

  private preparePersistPayload(resource: ResourceDefinition, data: Record<string, unknown>): Record<string, unknown> {
    const out = { ...data };
    for (const f of resource.fields) {
      if (f.dehydrated === false || (f.disabledWhenAst && ExprAst.evaluate(f.disabledWhenAst, out))) {
        delete out[f.name];
        continue;
      }
      if (f.type === 'richtext' && out[f.name] && typeof out[f.name] === 'object') {
        out[f.name] = JSON.stringify(out[f.name]);
      }
    }
    return out;
  }

  private mergeErrors(a: Record<string, string[]>, b: Record<string, string[]>): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(a)) out[k] = [...v];
    for (const [k, v] of Object.entries(b)) out[k] = [...(out[k] ?? []), ...v];
    return out;
  }

  private resolveCustomPage(routeId: string): PageDefinition | null {
    if (routeId.startsWith('dashboard/widgets/')) return { slug: routeId, label: 'Widget', sort: -100 };
    const slug = routeId.startsWith('pages.') ? routeId.slice(6) : routeId;
    const found = (this.panel.pages ?? []).find((p) => p.slug === slug);
    if (found) return found;
    if (routeId === 'dashboard') return { slug: 'dashboard', label: 'Dashboard', sort: -100 };
    return null;
  }

  private resolveRoute(routeId: string, recordId: string | null): [ResourceDefinition, string, string | null] {
    const parts = routeId.split('.');
    if (parts.length !== 2) throw new ProtocolException('NOT_FOUND', `Unknown route: ${routeId}`);
    const [slug, mode] = parts as [string, string];
    const resource = (this.panel.resources ?? {})[slug];
    if (!resource || !['list', 'create', 'edit', 'view'].includes(mode)) {
      throw new ProtocolException('NOT_FOUND', `Unknown route: ${routeId}`);
    }
    return [resource, mode, recordId];
  }

  private async buildInitialState(ctx: RequestContext, routeId: string, recordId: string | null): Promise<Record<string, unknown>> {
    const page = this.resolveCustomPage(routeId);
    if (page) {
      if (page.canAccess && !(await page.canAccess(ctx))) throw new ProtocolException('FORBIDDEN', 'Forbidden.');
      return { page_slug: page.slug, page_data: page.dataProvider ? await page.dataProvider(ctx) : {} };
    }
    const [resource, mode] = this.resolveRoute(routeId, recordId);
    if (mode === 'list') {
      if (!(await this.policy.authorize(ctx, resource.slug, 'viewAny'))) throw new ProtocolException('FORBIDDEN', 'Forbidden.');
      return { table: { search: '', sort: 'id', direction: 'asc', page: 1, per_page: 15 } };
    }
    if (mode === 'create') {
      if (!(await this.policy.authorize(ctx, resource.slug, 'create'))) throw new ProtocolException('FORBIDDEN', 'Forbidden.');
      const form: Record<string, unknown> = {};
      for (const f of resource.fields) form[f.name] = f.default ?? null;
      return { form, record_id: null };
    }
    if (!recordId) throw new ProtocolException('NOT_FOUND', 'Missing record ID.');
    let record = await this.persistence.findScopedRecord(ctx, resource.slug, recordId);
    if (!record) throw new ProtocolException('NOT_FOUND', 'Record not found.');
    const ability = mode === 'view' ? 'view' : 'update';
    if (!(await this.policy.authorize(ctx, resource.slug, ability, record))) throw new ProtocolException('FORBIDDEN', 'Forbidden.');
    if (resource.hydrateRecord) record = await resource.hydrateRecord(record, ctx, this.persistence);
    return { form: record, record_id: recordId };
  }

  private async buildSnapshot(
    ctx: RequestContext,
    routeId: string,
    recordId: string | null,
    state: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const page = this.resolveCustomPage(routeId);
    let resource: ResourceDefinition | null = null;
    let mode = 'page';
    if (!page) {
      [resource, mode] = this.resolveRoute(routeId, recordId);
    }

    const nav: Array<Record<string, unknown>> = [];
    for (const p of this.panel.pages ?? []) {
      if (p.canAccess && !(await p.canAccess(ctx))) continue;
      nav.push({
        slug: p.slug,
        label: p.label,
        route_id: p.slug,
        group: p.navigationGroup ?? null,
        cluster: p.cluster ?? null,
        sort: p.sort ?? 0,
        badge: p.badge ? await p.badge(ctx) : null,
        badge_color: p.badgeColor ?? 'primary',
        active: page !== null && page.slug === p.slug,
      });
    }
    for (const res of Object.values(this.panel.resources ?? {})) {
      if (await this.policy.authorize(ctx, res.slug, 'viewAny')) {
        nav.push({
          slug: res.slug,
          label: res.pluralLabel,
          route_id: `${res.slug}.list`,
          group: res.navigationGroup ?? null,
          cluster: res.cluster ?? null,
          sort: res.navigationSort ?? 0,
          badge: res.navigationBadge ? res.navigationBadge(ctx) : null,
          badge_color: 'primary',
          active: resource !== null && res.slug === resource.slug,
        });
      }
    }
    nav.sort((a, b) => Number(a.sort) - Number(b.sort) || String(a.label).localeCompare(String(b.label)));

    const breadcrumbs: Array<{ label: string; route_id: string | null }> = [{ label: this.panel.brandName, route_id: 'dashboard' }];
    if (page) {
      if (page.breadcrumbs && page.breadcrumbs.length > 0) {
        breadcrumbs.splice(0, breadcrumbs.length, ...page.breadcrumbs);
      } else {
        if (page.cluster) breadcrumbs.push({ label: page.cluster, route_id: null });
        if (page.slug !== 'dashboard') breadcrumbs.push({ label: page.label, route_id: routeId });
      }
    } else if (resource) {
      if (resource.cluster) breadcrumbs.push({ label: resource.cluster, route_id: null });
      breadcrumbs.push({ label: resource.pluralLabel, route_id: `${resource.slug}.list` });
      if (mode !== 'list') breadcrumbs.push({ label: `${mode[0]!.toUpperCase()}${mode.slice(1)}${recordId ? ` #${recordId}` : ''}`, route_id: routeId });
    }

    const base: Record<string, unknown> = {
      panel: {
        id: this.panel.id,
        brand_name: this.panel.brandName,
        colors: this.panel.colors ?? { primary: '#2563eb' },
        tenant: ctx.tenant ? { id: ctx.tenant.id, slug: ctx.tenant.slug, name: ctx.tenant.name, currency: ctx.currency } : null,
        actor: { id: ctx.principal?.id ?? '', roles: [...(ctx.principal?.roles ?? [])] },
        locale: ctx.locale,
        timezone: ctx.timezone,
      },
      navigation: nav,
      navigation_groups: this.panel.navigationGroups ?? [],
      clusters: this.panel.clusters ?? [],
      breadcrumbs,
      route_id: routeId,
    };

    if (page) {
      if (routeId.startsWith('dashboard/widgets/')) {
        const widgetId = routeId.slice('dashboard/widgets/'.length);
        const w = (this.panel.widgets ?? []).find((x) => x.id === widgetId);
        if (!w) throw new ProtocolException('NOT_FOUND', `Unknown widget: ${widgetId}`);
        if (w.canView && !(await w.canView(ctx))) throw new ProtocolException('FORBIDDEN', `Widget '${widgetId}' unauthorized.`);
        base.widget = {
          id: w.id,
          kind: w.kind,
          label: w.label,
          lazy: Boolean(w.lazy),
          poll_interval_seconds: w.pollIntervalSeconds ?? null,
          data: w.dataProvider ? await w.dataProvider(ctx, this.persistence, this.formatter) : {},
        };
      } else {
        const widgets: Record<string, unknown> = {};
        for (const w of this.panel.widgets ?? []) {
          if (w.canView && !(await w.canView(ctx))) continue;
          widgets[w.id] = {
            id: w.id,
            kind: w.kind,
            label: w.label,
            lazy: Boolean(w.lazy),
            poll_interval_seconds: w.pollIntervalSeconds ?? null,
            data: w.lazy ? null : w.dataProvider ? await w.dataProvider(ctx, this.persistence, this.formatter) : {},
          };
        }
        base.widgets = widgets;
      }
      base.page = {
        slug: page.slug,
        label: page.label,
        cluster: page.cluster ?? null,
        data: page.dataProvider ? await page.dataProvider(ctx) : state.page_data ?? {},
      };
      if (state.global_search) base.search = state.global_search;
      base.resource = null;
      base.fields = {};
      base.schema = [];
      return base;
    }

    const res = resource!;
    const masked = await this.policy.maskedFields(ctx, res.slug);
    base.resource = {
      slug: res.slug,
      label: res.label,
      plural_label: res.pluralLabel,
      mode,
      record_id: recordId,
      can_create: await this.policy.authorize(ctx, res.slug, 'create'),
      can_delete: await this.policy.authorize(ctx, res.slug, 'delete'),
    };

    if (mode === 'list') {
      const tq = (state.table ?? {}) as Record<string, unknown>;
      const extraWhere: Record<string, unknown> = {};
      if (res.parentResource && res.parentForeignKey && typeof tq.parent_id === 'string' && tq.parent_id !== '') {
        if (!(await this.persistence.existsScoped(ctx, res.parentResource, tq.parent_id))) {
          throw new ProtocolException('NOT_FOUND', `Parent ${res.parentResource} record not found.`);
        }
        extraWhere[res.parentForeignKey] = tq.parent_id;
      }
      const tableQuery: TableQuery = {
        search: String(tq.search ?? ''),
        sort: String(tq.sort ?? 'id'),
        direction: String(tq.direction ?? 'asc'),
        page: Number(tq.page ?? 1),
        perPage: Number(tq.per_page ?? 15),
        searchableColumns: res.searchableColumns ?? [],
        sortableColumns: res.sortableColumns ?? ['id'],
        filters: (tq.filters as Record<string, unknown>) ?? {},
        queryBuilderAst: (tq.query_builder as Record<string, unknown>) ?? null,
        allowedConstraints: res.allowedConstraints ?? [],
        groupBy: typeof tq.group_by === 'string' ? tq.group_by : null,
        extraWhereEquals: extraWhere,
        joinRelation: res.joinRelation ?? null,
        trashed: String(tq.trashed ?? 'without'),
      };
      const pageData = await this.persistence.queryRecords(ctx, res.slug, tableQuery);
      const rows: Array<Record<string, unknown>> = [];
      const groups: Record<string, string[]> = {};
      for (const row of pageData.rows) {
        const cells: Record<string, unknown> = {};
        for (const col of res.columns) {
          const isMasked = Boolean(col.masked) || masked.includes(col.name);
          const rawVal = Object.prototype.hasOwnProperty.call(row, col.name) ? row[col.name] : row[col.name.replace(/\./g, '_')];
          cells[col.name] = this.formatter.formatValue(rawVal ?? null, col.formatKind ?? 'text', ctx, isMasked, !isMasked);
        }
        rows.push({
          id: String(row.id),
          deleted_at: row.deleted_at ?? null,
          can_edit: await this.policy.authorize(ctx, res.slug, 'update', row),
          can_delete: await this.policy.authorize(ctx, res.slug, 'delete', row),
          cells,
        });
        if (tableQuery.groupBy) {
          const gk = String(row[tableQuery.groupBy] ?? 'unassigned');
          groups[gk] = groups[gk] ?? [];
          groups[gk]!.push(String(row.id));
        }
      }
      const rel = this.persistence as unknown as RelationalPersistencePort;
      const summaries = res.summaries && res.summaries.length > 0 && typeof rel.summarizeRecords === 'function'
        ? await rel.summarizeRecords(ctx, res.slug, tableQuery, res.summaries)
        : {};
      base.table = {
        columns: res.columns.map((c) => ({ name: c.name, label: c.label, sortable: Boolean(c.sortable), searchable: Boolean(c.searchable) })),
        visible_columns: (tq.visible_columns as string[] | undefined) ?? res.columns.map((c) => c.name),
        selected_ids: (tq.selected_ids as string[] | undefined) ?? [],
        query: tq,
        total: pageData.total,
        rows,
        groups,
        summaries,
        empty_state: { heading: res.emptyStateHeading ?? `No ${res.pluralLabel} found`, description: res.emptyStateDescription ?? 'Try adjusting filters or create a new record.' },
      };
      base.fields = {};
      base.schema = [];
      if (Array.isArray(state.mounted_actions) && state.mounted_actions.length > 0) base.mounted_actions = state.mounted_actions;
      return base;
    }

    const form = (state.form && typeof state.form === 'object' ? state.form : {}) as Record<string, unknown>;
    const schemaNodes: Array<Record<string, unknown>> = [];
    const fieldValues: Record<string, unknown> = {};
    for (const f of res.fields) {
      const nodeId = NodeId.field('form', f.name);
      const isMasked = Boolean(f.masked) || masked.includes(f.name);
      const val = isMasked ? null : (Object.prototype.hasOwnProperty.call(form, f.name) ? form[f.name] : f.default ?? null);
      let options = f.options ?? null;
      if (f.optionsResource) {
        const optsPage = await this.persistence.queryRecords(ctx, f.optionsResource, { perPage: 100 });
        options = {};
        for (const r of optsPage.rows) options[String(r.id)] = String(r[f.optionsLabelColumn ?? 'name'] ?? r.id);
      }
      schemaNodes.push({
        node_id: nodeId,
        name: f.name,
        label: f.label,
        type: f.type ?? 'text',
        component: f.component ?? null,
        required: Boolean(f.required),
        readonly: mode === 'view' || Boolean(f.readonly) || f.writable === false,
        live: Boolean(f.live),
        masked: isMasked,
        options,
        visible_when: f.visibleWhenAst ?? null,
        disabled_when: f.disabledWhenAst ?? null,
        required_when: f.requiredWhenAst ?? null,
        helper_text: f.helperText ?? null,
        formatted: this.formatter.formatValue(val && typeof val === 'object' ? null : val, f.formatKind ?? 'text', ctx, isMasked, !isMasked),
      });
      if (!isMasked) fieldValues[nodeId] = val;
    }
    base.schema = schemaNodes;
    base.fields = fieldValues;
    if (res.layout && res.layout.length > 0) base.layout = res.layout;

    if (recordId && res.relationManagers && res.relationManagers.length > 0) {
      const rel = this.persistence as unknown as RelationalPersistencePort;
      if (typeof rel.queryAttachedPivot === 'function') {
        const rels: Record<string, unknown> = {};
        for (const rm of res.relationManagers) {
          const rName = String(rm.name ?? '');
          if (!rName || !rm.pivot_table) continue;
          rels[rName] = {
            attached: await rel.queryAttachedPivot(ctx, String(rm.pivot_table), String(rm.parent_column), recordId, String(rm.related_column), String(rm.related_resource ?? rName)),
            unattached: await rel.queryUnattachedPivot(ctx, String(rm.pivot_table), String(rm.parent_column), recordId, String(rm.related_column), String(rm.related_resource ?? rName)),
          };
        }
        base.relations = rels;
      }
    }
    if (Array.isArray(state.mounted_actions) && state.mounted_actions.length > 0) base.mounted_actions = state.mounted_actions;
    return base;
  }

  private responseEnvelope(opts: {
    requestId: string;
    instanceId: string;
    revision: number;
    syncMode: 'patch' | 'snapshot' | 'noop';
    snapshot?: Record<string, unknown>;
    patch?: Rfc6902Op[];
    ackEditSeq?: Record<string, number>;
    validationErrors?: Record<string, string[]>;
    serverMutations?: Array<Record<string, unknown>>;
    effects?: Array<Record<string, unknown>>;
  }): Record<string, unknown> {
    const out: Record<string, unknown> = {
      protocol_version: PanelDispatcher.PROTOCOL_VERSION,
      request_id: opts.requestId,
      instance_id: opts.instanceId,
      revision: opts.revision,
      schema_definition_version: this.panel.schemaDefinitionVersion ?? '1.0.0',
      ack_edit_seq: opts.ackEditSeq ?? {},
      sync_mode: opts.syncMode,
      validation_errors: opts.validationErrors ?? {},
      server_mutations: opts.serverMutations ?? [],
      effects: opts.effects ?? [],
    };
    if (opts.syncMode === 'snapshot') out.snapshot = opts.snapshot ?? {};
    else if (opts.syncMode === 'patch') out.patch = opts.patch ?? [];
    return out;
  }
}
