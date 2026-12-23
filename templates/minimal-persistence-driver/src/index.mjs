export class CapabilityUnsupportedError extends Error {
  constructor(message) {
    super(message);
    this.code = 'CAPABILITY_UNSUPPORTED';
    this.httpStatus = 422;
  }
}

/**
 * Minimal flat-limited PersistencePort driver runnable outside monorepo.
 */
export class MinimalFlatPersistenceDriver {
  constructor() {
    this.stores = new Map();
  }

  capabilities() {
    return {
      adapter_id: '@example/minimal-persistence-driver',
      adapter_version: '0.1.0',
      tier: 'flat-limited',
      operations: {
        offset_pagination: true,
        cursor_pagination: false,
        case_insensitive_search: true,
        nested_relation_predicates: false,
        relation_aggregates: false,
        soft_deletes: false,
      },
      transactions: {
        acid_transactions: false,
        savepoints: false,
        optimistic_version_check: true,
      },
      supports(cap) {
        if (cap.startsWith('persistence.operations.')) {
          return Boolean(this.operations[cap.slice('persistence.operations.'.length)]);
        }
        if (cap.startsWith('persistence.transactions.')) {
          return Boolean(this.transactions[cap.slice('persistence.transactions.'.length)]);
        }
        return false;
      },
    };
  }

  table(resource) {
    if (!this.stores.has(resource)) this.stores.set(resource, new Map());
    return this.stores.get(resource);
  }

  async queryRecords(ctx, resource, query = {}) {
    if (query.joinRelation) {
      throw new CapabilityUnsupportedError('flat-limited driver does not support relational joins.');
    }
    const tenantId = ctx.tenant?.id ?? null;
    let rows = Array.from(this.table(resource).values()).filter((r) => !tenantId || r.tenant_id === tenantId);
    const search = String(query.search ?? '').toLowerCase();
    if (search) {
      rows = rows.filter((r) => Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(search)));
    }
    const total = rows.length;
    const page = Math.max(1, Number(query.page ?? 1));
    const perPage = Math.max(1, Number(query.perPage ?? 25));
    const sliced = rows.slice((page - 1) * perPage, page * perPage);
    return { rows: sliced.map((r) => ({ ...r })), total, page, perPage };
  }

  async findScopedRecord(ctx, resource, id) {
    const rec = this.table(resource).get(id);
    if (!rec) return null;
    if (ctx.tenant?.id && rec.tenant_id !== ctx.tenant.id) return null;
    return { ...rec };
  }

  async createRecord(ctx, resource, data) {
    const id = String(data.id ?? `${resource}-${this.table(resource).size + 1}`);
    const record = {
      ...data,
      id,
      tenant_id: ctx.tenant?.id ?? data.tenant_id ?? null,
      version: Number(data.version ?? 1),
    };
    this.table(resource).set(id, record);
    return { ...record };
  }

  async updateRecordOptimistic(ctx, resource, id, expectedVersion, data) {
    const existing = await this.findScopedRecord(ctx, resource, id);
    if (!existing || Number(existing.version) !== expectedVersion) return null;
    const updated = { ...existing, ...data, id, version: expectedVersion + 1 };
    this.table(resource).set(id, updated);
    return { ...updated };
  }

  async deleteRecord(ctx, resource, id) {
    const existing = await this.findScopedRecord(ctx, resource, id);
    if (!existing) return false;
    return this.table(resource).delete(id);
  }

  async existsScoped(ctx, resource, id) {
    return (await this.findScopedRecord(ctx, resource, id)) !== null;
  }

  async transaction(fn) {
    return fn();
  }

  async healthCheck() {
    return true;
  }
}
