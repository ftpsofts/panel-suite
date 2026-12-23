import { and, eq, or } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import type {
  ConditionalUpdatePort,
  IdempotencyLedgerPort,
  IdempotencyLookup,
  OutboxPort,
  PanelInstance,
  PersistenceCapabilities as PersistenceCapsType,
  PersistencePort,
  PolicyPort,
  RelationalPersistencePort,
  RequestContext,
  SoftDeletePersistencePort,
  StateStorePort,
  TablePage,
  TableQuery,
  TenantContext,
  TenantDirectoryPort,
} from '@ftpsofts/panel-suite-backend-node-core';
import {
  PersistenceCapabilities,
  ProtocolException,
  QueryBuilderValidator,
  randomHex,
} from '@ftpsofts/panel-suite-backend-node-core';
import { memberships, psOutbox, psPanelInstances, schema, tenants } from './schema.js';

export * from './schema.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DrizzleSqliteDb = BaseSQLiteDatabase<'sync' | 'async', any, typeof schema>;

export interface DrizzleRawExecutor {
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[];
  run(sql: string, params?: unknown[]): { changes: number };
  exec(sql: string): void;
  inTransaction<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Wraps a better-sqlite3 Database or bun:sqlite Database instance for safe raw parameterized queries
 * alongside typed Drizzle ORM table queries.
 */
export function wrapSqliteExecutor(sqlite: {
  prepare(sql: string): { all(...params: unknown[]): unknown[]; run(...params: unknown[]): { changes?: number | bigint } };
  exec(sql: string): void;
}): DrizzleRawExecutor {
  let depth = 0;
  return {
    all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
      return sqlite.prepare(sql).all(...params) as T[];
    },
    run(sql: string, params: unknown[] = []): { changes: number } {
      const res = sqlite.prepare(sql).run(...params);
      return { changes: Number(res?.changes ?? 0) };
    },
    exec(sql: string): void {
      sqlite.exec(sql);
    },
    async inTransaction<T>(fn: () => Promise<T>): Promise<T> {
      const nested = depth > 0;
      const sp = `sp_${depth + 1}`;
      depth++;
      try {
        sqlite.exec(nested ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
        const out = await fn();
        sqlite.exec(nested ? `RELEASE SAVEPOINT ${sp}` : 'COMMIT');
        return out;
      } catch (err) {
        try {
          sqlite.exec(nested ? `ROLLBACK TO SAVEPOINT ${sp}` : 'ROLLBACK');
        } catch {}
        throw err;
      } finally {
        depth--;
      }
    },
  };
}

const TABLE_MAP: Record<string, string> = {
  customers: 'customers',
  orders: 'orders',
  products: 'products',
  tags: 'tags',
  product_tags: 'product_tags',
  order_items: 'order_items',
  variants: 'variants',
  attachments: 'attachments',
  notifications: 'notifications',
};

const SOFT_DELETE_TABLES = new Set(['customers', 'orders']);
const VERSIONED_TABLES = new Set(['customers', 'orders', 'products']);
const CREATED_AT_TABLES = new Set(['customers', 'orders', 'products', 'attachments', 'notifications']);
const FLOAT_COLS = new Set(['credit_limit', 'unit_price', 'total_amount']);
const INT_COLS = new Set(['sort_order', 'version', 'quantity', 'byte_size', 'fencing_token']);
const BOOL_COLS = new Set(['is_active', 'app_mfa_enabled']);

function assertSafeIdentifier(ident: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(ident)) {
    throw new ProtocolException('INVALID_PAYLOAD', `Unsafe SQL identifier rejected: ${ident}`);
  }
  return ident;
}

function escapeLike(val: string): string {
  return val.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function normalizeValueForColumn(col: string, val: unknown): unknown {
  if (val === undefined || val === null) return null;
  if (FLOAT_COLS.has(col)) return Number(val);
  if (INT_COLS.has(col)) return Number.parseInt(String(val), 10);
  if (BOOL_COLS.has(col)) return Boolean(val) ? 1 : 0;
  return val;
}

export class DrizzlePersistenceAdapter
  implements
    PersistencePort,
    ConditionalUpdatePort,
    SoftDeletePersistencePort,
    RelationalPersistencePort,
    TenantDirectoryPort
{
  constructor(
    public readonly db: DrizzleSqliteDb,
    public readonly raw: DrizzleRawExecutor,
  ) {}

  public capabilities(): PersistenceCapsType {
    return new PersistenceCapabilities(
      '@ftpsofts/panel-suite-persistence-drizzle',
      '0.1.0',
      'relational-full',
      {
        joins: true,
        nested_relation_predicates: true,
        relation_sorting: true,
        aggregates_and_counts: true,
        relation_aggregates: true,
        polymorphic_relations: true,
        pivot_operations: true,
        pivot_duplicate_keys: true,
        soft_deletes: true,
        offset_pagination: true,
        cursor_pagination: true,
        bulk_reorder: true,
        case_insensitive_search: true,
      },
      {
        acid_transactions: true,
        savepoints: true,
        pessimistic_row_locking: false,
        optimistic_version_check: true,
        transactional_outbox_with_domain: true,
      },
    );
  }

  public async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.raw.inTransaction(fn);
  }

  public async healthCheck(): Promise<boolean> {
    try {
      this.raw.all('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  public async queryRecords(ctx: RequestContext, resource: string, query: TableQuery): Promise<TablePage> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const { selectSql, fromJoinSql, whereSql, params } = this.buildWhereParts(ctx, resource, table, query);

    const countRows = this.raw.all<{ cnt: number }>(`SELECT COUNT(*) AS cnt ${fromJoinSql} ${whereSql}`, params);
    const total = Number(countRows[0]?.cnt ?? 0);

    const sortable = query.sortableColumns ?? ['id'];
    const sortCol = sortable.includes(query.sort ?? 'id') ? (query.sort ?? 'id') : 'id';
    const sortMap = (query.joinRelation?.sort_map as Record<string, string> | undefined) ?? {};
    const sqlSortCol = assertSafeIdentifier(sortMap[sortCol] ?? `${table}.${sortCol}`);
    const dir = String(query.direction ?? 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
    const orderSql = sortCol === 'id' ? `ORDER BY ${sqlSortCol} ${dir}` : `ORDER BY ${sqlSortCol} ${dir}, ${table}.id ASC`;

    const perPage = Math.max(1, Math.min(500, query.perPage ?? 15));
    const page = Math.max(1, query.page ?? 1);
    const offset = (page - 1) * perPage;

    const rows = this.raw.all<Record<string, unknown>>(
      `SELECT ${selectSql} ${fromJoinSql} ${whereSql} ${orderSql} LIMIT ? OFFSET ?`,
      [...params, perPage, offset],
    );
    return { rows, total, page, perPage };
  }

  private buildWhereParts(
    ctx: RequestContext,
    resource: string,
    table: string,
    query: TableQuery,
  ): { selectSql: string; fromJoinSql: string; whereSql: string; params: unknown[] } {
    const selects = [`${table}.*`];
    let fromJoinSql = `FROM ${table}`;
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (query.joinRelation) {
      const relTable = assertSafeIdentifier(String(query.joinRelation.table ?? ''));
      const localKey = assertSafeIdentifier(String(query.joinRelation.local_key ?? ''));
      const foreignKey = assertSafeIdentifier(String(query.joinRelation.foreign_key ?? 'id'));
      if (ctx.tenant) {
        fromJoinSql += ` LEFT JOIN ${relTable} ON ${table}.${localKey} = ${relTable}.${foreignKey} AND ${relTable}.tenant_id = ?`;
        params.push(ctx.tenant.id);
      } else {
        fromJoinSql += ` LEFT JOIN ${relTable} ON ${table}.${localKey} = ${relTable}.${foreignKey}`;
      }
      const cols = (query.joinRelation.columns as Record<string, string> | undefined) ?? {};
      for (const [rc, alias] of Object.entries(cols)) {
        selects.push(`${relTable}.${assertSafeIdentifier(rc)} AS ${assertSafeIdentifier(alias)}`);
      }
    }

    if (ctx.tenant) {
      clauses.push(`${table}.tenant_id = ?`);
      params.push(ctx.tenant.id);
    }
    if (SOFT_DELETE_TABLES.has(resource)) {
      if (query.trashed === 'only') clauses.push(`${table}.deleted_at IS NOT NULL`);
      else if (query.trashed !== 'with') clauses.push(`${table}.deleted_at IS NULL`);
    }
    for (const [k, v] of Object.entries(query.extraWhereEquals ?? {})) {
      clauses.push(`${table}.${assertSafeIdentifier(k)} = ?`);
      params.push(v);
    }
    for (const [k, v] of Object.entries(query.filters ?? {})) {
      if (Array.isArray(v) && v.length > 0) {
        clauses.push(`${table}.${assertSafeIdentifier(k)} IN (${v.map(() => '?').join(', ')})`);
        params.push(...v);
      } else if (v !== null && v !== undefined && v !== '') {
        clauses.push(`${table}.${assertSafeIdentifier(k)} = ?`);
        params.push(v);
      }
    }

    if (query.search && query.searchableColumns && query.searchableColumns.length > 0) {
      const pattern = `%${escapeLike(query.search).toLowerCase()}%`;
      const orParts: string[] = [];
      for (const c of query.searchableColumns) {
        const qual = c.includes('.') ? assertSafeIdentifier(c) : `${table}.${assertSafeIdentifier(c)}`;
        orParts.push(`LOWER(${qual}) LIKE ? ESCAPE '\\'`);
        params.push(pattern);
      }
      clauses.push(`(${orParts.join(' OR ')})`);
    }

    if (query.queryBuilderAst) {
      QueryBuilderValidator.assertValid(
        query.queryBuilderAst,
        query.allowedConstraints && query.allowedConstraints.length > 0
          ? query.allowedConstraints
          : (query.sortableColumns ?? ['id']),
        this.capabilities(),
      );
      const [qbSql, qbParams] = this.compileQbNode(table, query.queryBuilderAst);
      if (qbSql) {
        clauses.push(qbSql);
        params.push(...qbParams);
      }
    }

    return {
      selectSql: selects.join(', '),
      fromJoinSql,
      whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
      params,
    };
  }

  private compileQbNode(table: string, node: Record<string, unknown>): [string, unknown[]] {
    if (Array.isArray(node.rules)) {
      const comb = String(node.combinator ?? 'and').toUpperCase() === 'OR' ? ' OR ' : ' AND ';
      const parts: string[] = [];
      const params: unknown[] = [];
      for (const ch of node.rules) {
        if (ch && typeof ch === 'object') {
          const [s, p] = this.compileQbNode(table, ch as Record<string, unknown>);
          if (s) {
            parts.push(s);
            params.push(...p);
          }
        }
      }
      return parts.length > 0 ? [`(${parts.join(comb)})`, params] : ['', []];
    }

    const constraint = String(node.constraint ?? '');
    const op = String(node.operator ?? 'equals');
    const val = node.value;
    const col = constraint.includes('.') ? assertSafeIdentifier(constraint) : `${table}.${assertSafeIdentifier(constraint)}`;
    switch (op) {
      case 'equals':
        return [`${col} = ?`, [normalizeValueForColumn(constraint, val)]];
      case 'not_equals':
        return [`${col} != ?`, [normalizeValueForColumn(constraint, val)]];
      case 'gt':
      case 'after':
        return [`${col} > ?`, [normalizeValueForColumn(constraint, val)]];
      case 'gte':
        return [`${col} >= ?`, [normalizeValueForColumn(constraint, val)]];
      case 'lt':
      case 'before':
        return [`${col} < ?`, [normalizeValueForColumn(constraint, val)]];
      case 'lte':
        return [`${col} <= ?`, [normalizeValueForColumn(constraint, val)]];
      case 'is_true':
        return [`${col} = 1`, []];
      case 'is_false':
        return [`${col} = 0`, []];
      case 'in': {
        const arr = Array.isArray(val) ? val : [val];
        return [`${col} IN (${arr.map(() => '?').join(', ')})`, arr];
      }
      case 'contains':
        return [`LOWER(${col}) LIKE ? ESCAPE '\\'`, [`%${escapeLike(String(val ?? '')).toLowerCase()}%`]];
      case 'starts_with':
        return [`LOWER(${col}) LIKE ? ESCAPE '\\'`, [`${escapeLike(String(val ?? '')).toLowerCase()}%`]];
      case 'ends_with':
        return [`LOWER(${col}) LIKE ? ESCAPE '\\'`, [`%${escapeLike(String(val ?? '')).toLowerCase()}`]];
      default:
        return ['1 = 1', []];
    }
  }

  public async findScopedRecord(ctx: RequestContext, resource: string, id: string): Promise<Record<string, unknown> | null> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const clauses = [`id = ?`];
    const params: unknown[] = [id];
    if (ctx.tenant) {
      clauses.push(`tenant_id = ?`);
      params.push(ctx.tenant.id);
    }
    if (SOFT_DELETE_TABLES.has(resource)) clauses.push(`deleted_at IS NULL`);
    const rows = this.raw.all<Record<string, unknown>>(`SELECT * FROM ${table} WHERE ${clauses.join(' AND ')} LIMIT 1`, params);
    return rows[0] ?? null;
  }

  public async createRecord(ctx: RequestContext, resource: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const id = typeof data.id === 'string' && data.id !== '' ? data.id : `${resource[0] ?? 'r'}-${randomHex(8)}`;
    const now = ctx.clock.nowUtc().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const payload: Record<string, unknown> = { ...data, id, tenant_id: ctx.tenant?.id ?? null };
    if (VERSIONED_TABLES.has(resource)) payload.version = 1;
    if (CREATED_AT_TABLES.has(resource)) payload.created_at = now;

    const cols = Object.keys(payload).map(assertSafeIdentifier);
    const vals = Object.keys(payload).map((k) => normalizeValueForColumn(k, payload[k]));
    this.raw.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals);
    return (await this.findScopedRecord(ctx, resource, id)) ?? payload;
  }

  public async updateRecordOptimistic(
    ctx: RequestContext,
    resource: string,
    id: string,
    expectedVersion: number,
    data: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const clean = { ...data };
    delete clean.id;
    delete clean.tenant_id;
    delete clean.version;
    delete clean.created_at;
    clean.version = expectedVersion + 1;

    const sets = Object.keys(clean).map((k) => `${assertSafeIdentifier(k)} = ?`);
    const params: unknown[] = Object.keys(clean).map((k) => normalizeValueForColumn(k, clean[k]));
    const wheres = [`id = ?`, `version = ?`];
    params.push(id, expectedVersion);
    if (ctx.tenant) {
      wheres.push(`tenant_id = ?`);
      params.push(ctx.tenant.id);
    }
    const { changes } = this.raw.run(`UPDATE ${table} SET ${sets.join(', ')} WHERE ${wheres.join(' AND ')}`, params);
    if (changes === 0) return null;
    return this.findScopedRecord(ctx, resource, id);
  }

  public async deleteRecord(ctx: RequestContext, resource: string, id: string): Promise<boolean> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const wheres = [`id = ?`];
    const params: unknown[] = [id];
    if (ctx.tenant) {
      wheres.push(`tenant_id = ?`);
      params.push(ctx.tenant.id);
    }
    return this.raw.run(`DELETE FROM ${table} WHERE ${wheres.join(' AND ')}`, params).changes > 0;
  }

  public async existsScoped(ctx: RequestContext, resource: string, id: string): Promise<boolean> {
    return (await this.findScopedRecord(ctx, resource, id)) !== null;
  }

  public async updateRecordConditional(
    ctx: RequestContext,
    resource: string,
    id: string,
    expectedEquals: Record<string, unknown>,
    data: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const clean = { ...data };
    delete clean.id;
    delete clean.tenant_id;
    delete clean.created_at;

    const sets = Object.keys(clean).map((k) => `${assertSafeIdentifier(k)} = ?`);
    const params: unknown[] = Object.keys(clean).map((k) => normalizeValueForColumn(k, clean[k]));
    const wheres = [`id = ?`];
    params.push(id);
    if (ctx.tenant) {
      wheres.push(`tenant_id = ?`);
      params.push(ctx.tenant.id);
    }
    for (const [k, v] of Object.entries(expectedEquals)) {
      if (v === null) wheres.push(`${assertSafeIdentifier(k)} IS NULL`);
      else {
        wheres.push(`${assertSafeIdentifier(k)} = ?`);
        params.push(v);
      }
    }
    const { changes } = this.raw.run(`UPDATE ${table} SET ${sets.join(', ')} WHERE ${wheres.join(' AND ')}`, params);
    if (changes === 0) return null;
    return this.findScopedRecord(ctx, resource, id);
  }

  public async softDeleteRecord(ctx: RequestContext, resource: string, id: string): Promise<boolean> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const now = ctx.clock.nowUtc().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const wheres = [`id = ?`, `deleted_at IS NULL`];
    const params: unknown[] = [now, id];
    if (ctx.tenant) {
      wheres.push(`tenant_id = ?`);
      params.push(ctx.tenant.id);
    }
    return this.raw.run(`UPDATE ${table} SET deleted_at = ? WHERE ${wheres.join(' AND ')}`, params).changes > 0;
  }

  public async restoreRecord(ctx: RequestContext, resource: string, id: string): Promise<boolean> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const wheres = [`id = ?`, `deleted_at IS NOT NULL`];
    const params: unknown[] = [id];
    if (ctx.tenant) {
      wheres.push(`tenant_id = ?`);
      params.push(ctx.tenant.id);
    }
    return this.raw.run(`UPDATE ${table} SET deleted_at = NULL WHERE ${wheres.join(' AND ')}`, params).changes > 0;
  }

  public async forceDeleteRecord(ctx: RequestContext, resource: string, id: string): Promise<boolean> {
    return this.deleteRecord(ctx, resource, id);
  }

  public async findScopedRecordIncludingTrashed(ctx: RequestContext, resource: string, id: string): Promise<Record<string, unknown> | null> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const wheres = [`id = ?`];
    const params: unknown[] = [id];
    if (ctx.tenant) {
      wheres.push(`tenant_id = ?`);
      params.push(ctx.tenant.id);
    }
    const rows = this.raw.all<Record<string, unknown>>(`SELECT * FROM ${table} WHERE ${wheres.join(' AND ')} LIMIT 1`, params);
    return rows[0] ?? null;
  }

  public async replicateRecord(ctx: RequestContext, resource: string, id: string, overrides: Record<string, unknown> = {}): Promise<Record<string, unknown> | null> {
    const src = await this.findScopedRecord(ctx, resource, id);
    if (!src) return null;
    const copy = { ...src };
    delete copy.id;
    delete copy.version;
    delete copy.created_at;
    delete copy.deleted_at;
    return this.createRecord(ctx, resource, { ...copy, ...overrides });
  }

  public async queryAttachedPivot(
    ctx: RequestContext,
    pivotTable: string,
    parentColumn: string,
    parentId: string,
    relatedKeyColumn: string,
    relatedResource: string,
  ): Promise<Array<Record<string, unknown>>> {
    const pt = assertSafeIdentifier(pivotTable);
    const pc = assertSafeIdentifier(parentColumn);
    const rc = assertSafeIdentifier(relatedKeyColumn);
    const relTable = TABLE_MAP[relatedResource] ?? assertSafeIdentifier(relatedResource);
    const wheres = [`${pt}.${pc} = ?`];
    const params: unknown[] = [parentId];
    if (ctx.tenant) {
      wheres.push(`${relTable}.tenant_id = ?`, `${pt}.tenant_id = ?`);
      params.push(ctx.tenant.id, ctx.tenant.id);
    }
    return this.raw.all<Record<string, unknown>>(
      `SELECT ${relTable}.*, ${pt}.sort_order AS pivot_sort_order FROM ${relTable} INNER JOIN ${pt} ON ${pt}.${rc} = ${relTable}.id WHERE ${wheres.join(' AND ')} ORDER BY ${pt}.sort_order ASC, ${relTable}.id ASC`,
      params,
    );
  }

  public async queryUnattachedPivot(
    ctx: RequestContext,
    pivotTable: string,
    parentColumn: string,
    parentId: string,
    relatedKeyColumn: string,
    relatedResource: string,
    search = '',
  ): Promise<Array<Record<string, unknown>>> {
    const pt = assertSafeIdentifier(pivotTable);
    const pc = assertSafeIdentifier(parentColumn);
    const rc = assertSafeIdentifier(relatedKeyColumn);
    const relTable = TABLE_MAP[relatedResource] ?? assertSafeIdentifier(relatedResource);
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (ctx.tenant) {
      clauses.push(`${relTable}.tenant_id = ?`);
      params.push(ctx.tenant.id);
    }
    const subTenant = ctx.tenant ? ` AND ${pt}.tenant_id = ?` : '';
    clauses.push(`NOT EXISTS (SELECT 1 FROM ${pt} WHERE ${pt}.${rc} = ${relTable}.id AND ${pt}.${pc} = ?${subTenant})`);
    params.push(parentId);
    if (ctx.tenant) params.push(ctx.tenant.id);
    if (search) {
      clauses.push(`LOWER(${relTable}.label) LIKE ? ESCAPE '\\'`);
      params.push(`%${escapeLike(search).toLowerCase()}%`);
    }
    return this.raw.all<Record<string, unknown>>(
      `SELECT * FROM ${relTable} WHERE ${clauses.join(' AND ')} ORDER BY ${relTable}.id ASC LIMIT 100`,
      params,
    );
  }

  public async attachPivot(
    ctx: RequestContext,
    pivotTable: string,
    parentColumn: string,
    parentId: string,
    relatedKeyColumn: string,
    relatedId: string,
    pivotData: Record<string, unknown> = {},
  ): Promise<boolean> {
    const pt = assertSafeIdentifier(pivotTable);
    const pc = assertSafeIdentifier(parentColumn);
    const rc = assertSafeIdentifier(relatedKeyColumn);
    const exists = this.raw.all(
      `SELECT 1 FROM ${pt} WHERE ${pc} = ? AND ${rc} = ?${ctx.tenant ? ' AND tenant_id = ?' : ''} LIMIT 1`,
      ctx.tenant ? [parentId, relatedId, ctx.tenant.id] : [parentId, relatedId],
    );
    if (exists.length > 0) return true;
    const id = typeof pivotData.id === 'string' ? pivotData.id : `pt-${randomHex(8)}`;
    const sortOrder = Number(pivotData.sort_order ?? 0);
    this.raw.run(
      `INSERT INTO ${pt} (id, tenant_id, ${pc}, ${rc}, sort_order) VALUES (?, ?, ?, ?, ?)`,
      [id, ctx.tenant?.id ?? null, parentId, relatedId, sortOrder],
    );
    return true;
  }

  public async detachPivot(
    ctx: RequestContext,
    pivotTable: string,
    parentColumn: string,
    parentId: string,
    relatedKeyColumn: string,
    relatedId: string,
  ): Promise<boolean> {
    const pt = assertSafeIdentifier(pivotTable);
    const pc = assertSafeIdentifier(parentColumn);
    const rc = assertSafeIdentifier(relatedKeyColumn);
    return (
      this.raw.run(
        `DELETE FROM ${pt} WHERE ${pc} = ? AND ${rc} = ?${ctx.tenant ? ' AND tenant_id = ?' : ''}`,
        ctx.tenant ? [parentId, relatedId, ctx.tenant.id] : [parentId, relatedId],
      ).changes > 0
    );
  }

  public async associateRecord(ctx: RequestContext, resource: string, id: string, foreignKey: string, parentId: string | null): Promise<boolean> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const fk = assertSafeIdentifier(foreignKey);
    return (
      this.raw.run(
        `UPDATE ${table} SET ${fk} = ? WHERE id = ?${ctx.tenant ? ' AND tenant_id = ?' : ''}`,
        ctx.tenant ? [parentId, id, ctx.tenant.id] : [parentId, id],
      ).changes > 0
    );
  }

  public async reorderRecords(ctx: RequestContext, resource: string, orderedIds: string[], sortColumn = 'sort_order'): Promise<void> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const col = assertSafeIdentifier(sortColumn);
    for (let i = 0; i < orderedIds.length; i++) {
      this.raw.run(
        `UPDATE ${table} SET ${col} = ? WHERE id = ?${ctx.tenant ? ' AND tenant_id = ?' : ''}`,
        ctx.tenant ? [i + 1, orderedIds[i], ctx.tenant.id] : [i + 1, orderedIds[i]],
      );
    }
  }

  public async summarizeRecords(
    ctx: RequestContext,
    resource: string,
    query: TableQuery,
    summarizers: Array<{ column: string; type: string; label?: string }>,
  ): Promise<Record<string, unknown>> {
    const table = TABLE_MAP[resource] ?? assertSafeIdentifier(resource);
    const { fromJoinSql, whereSql, params } = this.buildWhereParts(ctx, resource, table, query);
    const out: Record<string, unknown> = {};
    for (const s of summarizers) {
      const col = assertSafeIdentifier(s.column);
      const t = s.type.toLowerCase();
      const qual = `${table}.${col}`;
      if (t === 'range') {
        const rows = this.raw.all<{ mn: unknown; mx: unknown }>(`SELECT MIN(${qual}) AS mn, MAX(${qual}) AS mx ${fromJoinSql} ${whereSql}`, params);
        out[`${s.column}.range`] = { min: rows[0]?.mn ?? null, max: rows[0]?.mx ?? null };
      } else {
        const fn = t === 'sum' ? 'SUM' : t === 'avg' ? 'AVG' : t === 'min' ? 'MIN' : t === 'max' ? 'MAX' : 'COUNT';
        const rows = this.raw.all<{ val: unknown }>(`SELECT ${fn}(${qual}) AS val ${fromJoinSql} ${whereSql}`, params);
        const rawVal = rows[0]?.val;
        out[`${s.column}.${t}`] = t === 'count' ? Number(rawVal ?? 0) : rawVal === null || rawVal === undefined ? 0 : Number(rawVal);
      }
    }
    return out;
  }

  public async findTenantBySlug(slug: string): Promise<TenantContext | null> {
    const rows = await this.db.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
    const t = rows[0];
    return t ? { id: t.id, slug: t.slug, name: t.name, currency: t.default_currency } : null;
  }

  public async findTenantById(id: string): Promise<TenantContext | null> {
    const rows = await this.db.select().from(tenants).where(eq(tenants.id, id)).limit(1);
    const t = rows[0];
    return t ? { id: t.id, slug: t.slug, name: t.name, currency: t.default_currency } : null;
  }
}

export class DrizzleStateStore implements StateStorePort {
  constructor(
    private readonly db: DrizzleSqliteDb,
    private readonly raw: DrizzleRawExecutor,
  ) {}

  public async load(instanceId: string): Promise<PanelInstance | null> {
    const rows = await this.db
      .select()
      .from(psPanelInstances)
      .where(eq(psPanelInstances.instance_id, instanceId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      instanceId: row.instance_id,
      panelId: row.panel_id,
      tenantId: row.tenant_id,
      principalId: row.principal_id,
      sessionId: row.session_id,
      routeId: row.route_id,
      schemaDefinitionVersion: row.schema_definition_version,
      revision: row.revision,
      state: JSON.parse(row.state_json) as Record<string, unknown>,
      lastSnapshot: JSON.parse(row.last_snapshot_json) as Record<string, unknown>,
      expiresAtEpochMs: Number(row.expires_at_epoch_ms),
    };
  }

  public async create(instance: PanelInstance): Promise<void> {
    await this.db.insert(psPanelInstances).values({
      instance_id: instance.instanceId,
      panel_id: instance.panelId,
      tenant_id: instance.tenantId,
      principal_id: instance.principalId,
      session_id: instance.sessionId,
      route_id: instance.routeId,
      schema_definition_version: instance.schemaDefinitionVersion,
      revision: instance.revision,
      state_json: JSON.stringify(instance.state),
      last_snapshot_json: JSON.stringify(instance.lastSnapshot),
      expires_at_epoch_ms: instance.expiresAtEpochMs,
    });
  }

  public async compareAndSwap(instanceId: string, expectedRevision: number, next: PanelInstance): Promise<boolean> {
    const res = this.raw.run(
      `UPDATE ps_panel_instances SET route_id = ?, schema_definition_version = ?, revision = ?, state_json = ?, last_snapshot_json = ?, expires_at_epoch_ms = ? WHERE instance_id = ? AND revision = ?`,
      [
        next.routeId,
        next.schemaDefinitionVersion,
        next.revision,
        JSON.stringify(next.state),
        JSON.stringify(next.lastSnapshot),
        next.expiresAtEpochMs,
        instanceId,
        expectedRevision,
      ],
    );
    return res.changes === 1;
  }

  public async delete(instanceId: string): Promise<void> {
    await this.db.delete(psPanelInstances).where(eq(psPanelInstances.instance_id, instanceId));
  }

  public async healthCheck(): Promise<boolean> {
    try {
      this.raw.all('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }
}

export class DrizzleIdempotencyLedger implements IdempotencyLedgerPort {
  constructor(private readonly adapter: DrizzlePersistenceAdapter) {}

  public async acquireOrReplay(
    scopeKey: string,
    idempotencyKey: string,
    payloadHash: string,
    ttlSeconds = 86400,
  ): Promise<IdempotencyLookup> {
    const rows = this.adapter.raw.all<Record<string, unknown>>(
      `SELECT payload_hash, status, domain_revision, outcome_json FROM ps_idempotency_ledger WHERE scope_key = ? AND idempotency_key = ? LIMIT 1`,
      [scopeKey, idempotencyKey],
    );
    const existing = rows[0];
    if (existing) {
      if (String(existing.payload_hash) !== payloadHash) {
        return { status: 'payload_mismatch' };
      }
      if (String(existing.status) === 'committed') {
        return {
          status: 'committed',
          outcome: JSON.parse(String(existing.outcome_json)) as Record<string, unknown>,
          domainRevision: Number(existing.domain_revision ?? 0),
        };
      }
      return { status: 'reserved' };
    }

    const now = new Date();
    const expires = new Date(now.getTime() + ttlSeconds * 1000);
    this.adapter.raw.run(
      `INSERT INTO ps_idempotency_ledger (scope_key, idempotency_key, payload_hash, status, domain_revision, outcome_json, created_at, expires_at) VALUES (?, ?, ?, 'in_flight', 0, '{}', ?, ?)`,
      [
        scopeKey,
        idempotencyKey,
        payloadHash,
        now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
        expires.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      ],
    );
    return { status: 'reserved' };
  }

  public async commitOutcome(scopeKey: string, idempotencyKey: string, domainRevision: number, outcome: Record<string, unknown>): Promise<void> {
    this.adapter.raw.run(
      `UPDATE ps_idempotency_ledger SET status = 'committed', domain_revision = ?, outcome_json = ? WHERE scope_key = ? AND idempotency_key = ?`,
      [domainRevision, JSON.stringify(outcome), scopeKey, idempotencyKey],
    );
  }
}

export class DrizzleOutboxStore implements OutboxPort {
  constructor(private readonly adapter: DrizzlePersistenceAdapter) {}

  public async enqueue(ctx: RequestContext, effectId: string, topic: string, payload: Record<string, unknown>): Promise<void> {
    const existing = await this.adapter.db
      .select({ effect_id: psOutbox.effect_id })
      .from(psOutbox)
      .where(eq(psOutbox.effect_id, effectId))
      .limit(1);
    if (existing.length > 0) return;

    const now = ctx.clock.nowUtc().toISOString().replace(/\.\d{3}Z$/, 'Z');
    await this.adapter.db.insert(psOutbox).values({
      id: `obx-${randomHex(8)}`,
      tenant_id: ctx.tenant?.id ?? 'global',
      effect_id: effectId,
      topic,
      payload_json: JSON.stringify(payload),
      status: 'pending',
      attempts: 0,
      created_at: now,
    });
  }

  public async pending(tenantId?: string | null, limit = 100): Promise<Array<Record<string, unknown>>> {
    if (tenantId) {
      return this.adapter.raw.all<Record<string, unknown>>(
        `SELECT * FROM ps_outbox WHERE status = 'pending' AND tenant_id = ? ORDER BY created_at ASC LIMIT ?`,
        [tenantId, limit],
      );
    }
    return this.adapter.raw.all<Record<string, unknown>>(
      `SELECT * FROM ps_outbox WHERE status = 'pending' ORDER BY created_at ASC LIMIT ?`,
      [limit],
    );
  }

  public async markDispatched(effectId: string): Promise<boolean> {
    return (
      this.adapter.raw.run(`UPDATE ps_outbox SET status = 'dispatched' WHERE effect_id = ?`, [effectId]).changes > 0
    );
  }
}

export class DrizzleMembershipPolicy implements PolicyPort {
  constructor(private readonly db: DrizzleSqliteDb) {}

  public canAccessPanel(ctx: RequestContext): boolean {
    return ctx.principal !== null;
  }

  public async canAccessTenant(ctx: RequestContext, tenantId: string): Promise<boolean> {
    if (!ctx.principal) return false;
    const rows = await this.db
      .select()
      .from(memberships)
      .where(and(eq(memberships.tenant_id, tenantId), eq(memberships.user_id, ctx.principal.id)))
      .limit(1);
    return rows.length > 0;
  }

  public async authorize(ctx: RequestContext, _resource: string, ability: string, record: Record<string, unknown> | null = null): Promise<boolean> {
    if (!ctx.principal || !ctx.tenant) return false;
    const rows = await this.db
      .select()
      .from(memberships)
      .where(and(eq(memberships.tenant_id, ctx.tenant.id), eq(memberships.user_id, ctx.principal.id)))
      .limit(1);
    const row = rows[0];
    if (!row) return false;
    if (record && record.tenant_id !== undefined && String(record.tenant_id) !== ctx.tenant.id) return false;

    const role = row.role;
    if (role === 'admin') {
      return ['viewAny', 'view', 'create', 'update', 'delete', 'restore', 'forceDelete', 'replicate', 'approve', 'export', 'import'].includes(ability);
    }
    if (role === 'manager') {
      return ['viewAny', 'view', 'create', 'update', 'replicate', 'approve', 'export'].includes(ability);
    }
    if (role === 'viewer') {
      return ['viewAny', 'view'].includes(ability);
    }
    return false;
  }

  public async maskedFields(ctx: RequestContext, resource: string): Promise<string[]> {
    if (resource !== 'customers') return [];
    if (!ctx.principal || !ctx.tenant) return ['tax_id'];
    const rows = await this.db
      .select()
      .from(memberships)
      .where(and(eq(memberships.tenant_id, ctx.tenant.id), eq(memberships.user_id, ctx.principal.id)))
      .limit(1);
    return rows[0]?.role === 'admin' ? [] : ['tax_id'];
  }

  public filterWritable(_ctx: RequestContext, _resource: string, input: Record<string, unknown>, schemaWritableFields: string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of schemaWritableFields) {
      if (Object.prototype.hasOwnProperty.call(input, f)) out[f] = input[f];
    }
    return out;
  }
}

export function migrateAndSeedDrizzle(raw: DrizzleRawExecutor, seed: Record<string, unknown>): void {
  const ddl = [
    `PRAGMA foreign_keys = ON;`,
    `CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, default_currency TEXT NOT NULL DEFAULT 'USD', default_timezone TEXT NOT NULL DEFAULT 'UTC', created_at TEXT NOT NULL);`,
    `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, locale TEXT NOT NULL DEFAULT 'en-US', timezone TEXT NOT NULL DEFAULT 'America/New_York', app_mfa_enabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);`,
    `CREATE TABLE IF NOT EXISTS memberships (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id, user_id));`,
    `CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, country_code TEXT NOT NULL, tax_id TEXT NULL, credit_limit REAL NOT NULL DEFAULT 0, notes TEXT NULL, is_active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id, email));`,
    `CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT NOT NULL, name TEXT NOT NULL, unit_price REAL NOT NULL, status TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, UNIQUE(tenant_id, sku));`,
    `CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, slug TEXT NOT NULL, label TEXT NOT NULL, UNIQUE(tenant_id, slug));`,
    `CREATE TABLE IF NOT EXISTS product_tags (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, product_id TEXT NOT NULL, tag_id TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);`,
    `CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, customer_id TEXT NOT NULL, order_number TEXT NOT NULL, status TEXT NOT NULL, order_date TEXT NOT NULL, total_amount REAL NOT NULL DEFAULT 0, rich_notes_ast TEXT NULL, version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id, order_number));`,
    `CREATE TABLE IF NOT EXISTS order_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, order_id TEXT NOT NULL, product_id TEXT NOT NULL, quantity INTEGER NOT NULL, unit_price REAL NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);`,
    `CREATE TABLE IF NOT EXISTS variants (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, order_item_id TEXT NOT NULL, attribute_key TEXT NOT NULL, attribute_value TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);`,
    `CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, resource_type TEXT NULL, resource_id TEXT NULL, state TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE, mime_type TEXT NOT NULL, byte_size INTEGER NOT NULL, sha256 TEXT NOT NULL, fencing_token INTEGER NOT NULL DEFAULT 0, expires_at TEXT NULL, created_at TEXT NOT NULL);`,
    `CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NULL, read_at TEXT NULL, created_at TEXT NOT NULL);`,
    `CREATE TABLE IF NOT EXISTS ps_idempotency_ledger (scope_key TEXT NOT NULL, idempotency_key TEXT NOT NULL, payload_hash TEXT NOT NULL, status TEXT NOT NULL, domain_revision INTEGER NOT NULL DEFAULT 0, outcome_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (scope_key, idempotency_key));`,
    `CREATE TABLE IF NOT EXISTS ps_outbox (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, effect_id TEXT NOT NULL UNIQUE, topic TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);`,
    `CREATE TABLE IF NOT EXISTS ps_panel_instances (instance_id TEXT PRIMARY KEY, panel_id TEXT NOT NULL, tenant_id TEXT NULL, principal_id TEXT NOT NULL, session_id TEXT NULL, route_id TEXT NOT NULL, schema_definition_version TEXT NOT NULL, revision INTEGER NOT NULL, state_json TEXT NOT NULL, last_snapshot_json TEXT NOT NULL, expires_at_epoch_ms BIGINT NOT NULL);`,
  ];
  for (const sql of ddl) {
    raw.exec(sql);
  }
  const existing = raw.all<{ c: number }>('SELECT COUNT(*) AS c FROM tenants');
  if (Number(existing[0]?.c ?? 0) > 0) return;

  for (const tableName of [
    'tenants',
    'users',
    'memberships',
    'customers',
    'products',
    'tags',
    'product_tags',
    'orders',
    'order_items',
    'variants',
    'attachments',
    'notifications',
  ]) {
    const rows = Array.isArray(seed[tableName]) ? (seed[tableName] as Array<Record<string, unknown>>) : [];
    for (const r of rows) {
      const cols = Object.keys(r).map(assertSafeIdentifier);
      const vals = Object.keys(r).map((k) => normalizeValueForColumn(k, r[k]));
      raw.run(`INSERT INTO ${tableName} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals);
    }
  }
}

export async function resolveDrizzleFastifyContext(
  db: DrizzleSqliteDb,
  slugOrId: string,
): Promise<TenantContext | null> {
  const rows = await db
    .select()
    .from(tenants)
    .where(or(eq(tenants.slug, slugOrId), eq(tenants.id, slugOrId)))
    .limit(1);
  const t = rows[0];
  return t ? { id: t.id, slug: t.slug, name: t.name, currency: t.default_currency } : null;
}
