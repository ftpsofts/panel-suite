export interface ClockPort {
  nowMillis(): number;
  nowUtc(): Date;
}

export class SystemClock implements ClockPort {
  public nowMillis(): number {
    return Date.now();
  }
  public nowUtc(): Date {
    return new Date();
  }
}

export class FixedClock implements ClockPort {
  private readonly epochMs: number;

  constructor(isoUtc: string) {
    this.epochMs = Date.parse(isoUtc);
    if (Number.isNaN(this.epochMs)) {
      throw new Error(`Invalid FixedClock ISO timestamp: ${isoUtc}`);
    }
  }

  public nowMillis(): number {
    return this.epochMs;
  }

  public nowUtc(): Date {
    return new Date(this.epochMs);
  }
}

export interface Principal {
  readonly id: string;
  readonly guard: string;
  readonly modelType: string;
  readonly roles: readonly string[];
}

export interface TenantContext {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly currency?: string;
}

export interface RequestContext {
  readonly correlationId: string;
  readonly panelId: string;
  readonly principal: Principal | null;
  readonly sessionId: string | null;
  readonly tenant: TenantContext | null;
  readonly locale: string;
  readonly timezone: string;
  readonly currency: string;
  readonly deadlineUtcMs: number;
  readonly trustedOrigin: string;
  readonly clock: ClockPort;
}

export function createRequestContext(opts: {
  correlationId: string;
  panelId: string;
  principal?: Principal | null;
  sessionId?: string | null;
  tenant?: TenantContext | null;
  locale?: string;
  timezone?: string;
  currency?: string;
  deadlineUtcMs?: number;
  trustedOrigin?: string;
  clock?: ClockPort;
}): RequestContext {
  return Object.freeze({
    correlationId: opts.correlationId,
    panelId: opts.panelId,
    principal: opts.principal ? Object.freeze({ ...opts.principal, roles: Object.freeze([...opts.principal.roles]) }) : null,
    sessionId: opts.sessionId ?? null,
    tenant: opts.tenant ? Object.freeze({ ...opts.tenant }) : null,
    locale: opts.locale ?? 'en-US',
    timezone: opts.timezone ?? 'UTC',
    currency: opts.currency ?? opts.tenant?.currency ?? 'USD',
    deadlineUtcMs: opts.deadlineUtcMs ?? 0,
    trustedOrigin: opts.trustedOrigin ?? 'http://localhost',
    clock: opts.clock ?? new SystemClock(),
  });
}

export class PersistenceCapabilities {
  constructor(
    public readonly adapterId: string,
    public readonly adapterVersion: string,
    public readonly tier: 'relational-full' | 'relational-limited' | 'flat-limited',
    public readonly operations: Record<string, boolean>,
    public readonly transactions: Record<string, boolean>,
    public readonly nullSortOrder: string = 'driver_default',
    public readonly collationSensitivity: string = 'case_insensitive',
    public readonly nativeEscapeHatchSupported: boolean = false,
  ) {}

  public supports(capability: string): boolean {
    if (capability.startsWith('persistence.operations.')) {
      const k = capability.slice('persistence.operations.'.length);
      return Boolean(this.operations[k]);
    }
    if (capability.startsWith('persistence.transactions.')) {
      const k = capability.slice('persistence.transactions.'.length);
      return Boolean(this.transactions[k]);
    }
    return false;
  }

  public toJSON(): Record<string, unknown> {
    return {
      adapter_id: this.adapterId,
      adapter_version: this.adapterVersion,
      tier: this.tier,
      operations: this.operations,
      transactions: this.transactions,
      null_sort_order: this.nullSortOrder,
      collation_sensitivity: this.collationSensitivity,
      native_escape_hatch_supported: this.nativeEscapeHatchSupported,
    };
  }
}

export interface TableQuery {
  search?: string;
  sort?: string;
  direction?: 'asc' | 'desc' | string;
  page?: number;
  perPage?: number;
  searchableColumns?: string[];
  sortableColumns?: string[];
  filters?: Record<string, unknown>;
  queryBuilderAst?: Record<string, unknown> | null;
  allowedConstraints?: string[];
  groupBy?: string | null;
  extraWhereEquals?: Record<string, unknown>;
  joinRelation?: Record<string, unknown> | null;
  trashed?: 'without' | 'with' | 'only' | string;
}

export interface TablePage {
  rows: Array<Record<string, unknown>>;
  total: number;
  page: number;
  perPage: number;
}

export interface PanelInstance {
  instanceId: string;
  panelId: string;
  tenantId: string | null;
  principalId: string;
  sessionId: string | null;
  routeId: string;
  schemaDefinitionVersion: string;
  revision: number;
  state: Record<string, unknown>;
  lastSnapshot: Record<string, unknown>;
  expiresAtEpochMs: number;
}

export interface IdempotencyLookup {
  status: 'reserved' | 'committed' | 'payload_mismatch';
  outcome?: Record<string, unknown>;
  domainRevision?: number;
}

export interface LockLease {
  resourceKey: string;
  ownerToken: string;
  fencingToken: number;
  ttlMs: number;
}

export interface PersistencePort {
  capabilities(): PersistenceCapabilities;
  queryRecords(ctx: RequestContext, resource: string, query: TableQuery): Promise<TablePage>;
  findScopedRecord(ctx: RequestContext, resource: string, id: string): Promise<Record<string, unknown> | null>;
  createRecord(ctx: RequestContext, resource: string, data: Record<string, unknown>): Promise<Record<string, unknown>>;
  updateRecordOptimistic(
    ctx: RequestContext,
    resource: string,
    id: string,
    expectedVersion: number,
    data: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  deleteRecord(ctx: RequestContext, resource: string, id: string): Promise<boolean>;
  existsScoped(ctx: RequestContext, resource: string, id: string): Promise<boolean>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  healthCheck(): Promise<boolean>;
}

export interface ConditionalUpdatePort {
  updateRecordConditional(
    ctx: RequestContext,
    resource: string,
    id: string,
    expectedEquals: Record<string, unknown>,
    data: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
}

export interface SoftDeletePersistencePort {
  softDeleteRecord(ctx: RequestContext, resource: string, id: string): Promise<boolean>;
  restoreRecord(ctx: RequestContext, resource: string, id: string): Promise<boolean>;
  forceDeleteRecord(ctx: RequestContext, resource: string, id: string): Promise<boolean>;
  findScopedRecordIncludingTrashed(ctx: RequestContext, resource: string, id: string): Promise<Record<string, unknown> | null>;
  replicateRecord(ctx: RequestContext, resource: string, id: string, overrides?: Record<string, unknown>): Promise<Record<string, unknown> | null>;
}

export interface RelationalPersistencePort {
  queryAttachedPivot(
    ctx: RequestContext,
    pivotTable: string,
    parentColumn: string,
    parentId: string,
    relatedKeyColumn: string,
    relatedResource: string,
  ): Promise<Array<Record<string, unknown>>>;
  queryUnattachedPivot(
    ctx: RequestContext,
    pivotTable: string,
    parentColumn: string,
    parentId: string,
    relatedKeyColumn: string,
    relatedResource: string,
    search?: string,
  ): Promise<Array<Record<string, unknown>>>;
  attachPivot(
    ctx: RequestContext,
    pivotTable: string,
    parentColumn: string,
    parentId: string,
    relatedKeyColumn: string,
    relatedId: string,
    pivotData?: Record<string, unknown>,
  ): Promise<boolean>;
  detachPivot(
    ctx: RequestContext,
    pivotTable: string,
    parentColumn: string,
    parentId: string,
    relatedKeyColumn: string,
    relatedId: string,
  ): Promise<boolean>;
  associateRecord(
    ctx: RequestContext,
    resource: string,
    id: string,
    foreignKey: string,
    parentId: string | null,
  ): Promise<boolean>;
  reorderRecords(
    ctx: RequestContext,
    resource: string,
    orderedIds: string[],
    sortColumn?: string,
  ): Promise<void>;
  summarizeRecords(
    ctx: RequestContext,
    resource: string,
    query: TableQuery,
    summarizers: Array<{ column: string; type: string; label?: string }>,
  ): Promise<Record<string, unknown>>;
}

export interface TenantDirectoryPort {
  findTenantBySlug(slug: string): Promise<TenantContext | null>;
  findTenantById(id: string): Promise<TenantContext | null>;
}

export interface StateStorePort {
  load(instanceId: string): Promise<PanelInstance | null>;
  create(instance: PanelInstance): Promise<void>;
  compareAndSwap(instanceId: string, expectedRevision: number, next: PanelInstance): Promise<boolean>;
  delete(instanceId: string): Promise<void>;
  healthCheck(): Promise<boolean>;
}

export interface IdempotencyLedgerPort {
  acquireOrReplay(
    scopeKey: string,
    idempotencyKey: string,
    payloadHash: string,
    ttlSeconds?: number,
  ): Promise<IdempotencyLookup>;
  commitOutcome(
    scopeKey: string,
    idempotencyKey: string,
    domainRevision: number,
    outcome: Record<string, unknown>,
  ): Promise<void>;
}

export interface OutboxPort {
  enqueue(ctx: RequestContext, effectId: string, topic: string, payload: Record<string, unknown>): Promise<void>;
  pending(tenantId?: string | null, limit?: number): Promise<Array<Record<string, unknown>>>;
  markDispatched(effectId: string): Promise<boolean>;
}

export interface LockPort {
  acquire(resourceKey: string, ownerToken: string, ttlMs?: number): Promise<LockLease | null>;
  release(resourceKey: string, ownerToken: string): Promise<boolean>;
  healthCheck(): Promise<boolean>;
}

export interface StoragePort {
  putQuarantine(objectKey: string, bytes: Uint8Array): Promise<void>;
  existsQuarantine(objectKey: string): Promise<boolean>;
  promoteToDurable(quarantineKey: string, durableKey: string): Promise<void>;
  existsDurable(durableKey: string): Promise<boolean>;
  deleteQuarantine(objectKey: string): Promise<void>;
}

export interface PolicyPort {
  canAccessPanel(ctx: RequestContext, panelId: string): Promise<boolean> | boolean;
  canAccessTenant(ctx: RequestContext, tenantId: string): Promise<boolean> | boolean;
  authorize(ctx: RequestContext, resource: string, ability: string, record?: Record<string, unknown> | null): Promise<boolean> | boolean;
  maskedFields(ctx: RequestContext, resource: string): Promise<string[]> | string[];
  filterWritable(ctx: RequestContext, resource: string, input: Record<string, unknown>, schemaWritableFields: string[]): Record<string, unknown>;
}
