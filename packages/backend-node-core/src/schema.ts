import type { PersistenceCapabilities, PersistencePort, RequestContext } from './contracts.js';
import type { DisplayFormatter } from './formatting.js';
import { ProtocolException } from './errors.js';
import { randomHex } from './payload.js';

export class NodeId {
  public static sanitizeSegment(segment: string): string {
    const cleaned = segment.replace(/[<>"'`\x00-\x1F\x7F]/g, '');
    return cleaned.replace(/%/g, '%25').replace(/\//g, '%2F').replace(/#/g, '%23');
  }

  public static build(rootScope: string, segments: Array<{ segment: string; itemId?: string }>): string {
    const parts = [NodeId.sanitizeSegment(rootScope)];
    for (const seg of segments) {
      let token = NodeId.sanitizeSegment(seg.segment);
      if (seg.itemId) {
        token += `#${NodeId.sanitizeSegment(seg.itemId)}`;
      }
      parts.push(token);
    }
    return parts.join('/');
  }

  public static field(rootScope: string, fieldName: string): string {
    return NodeId.build(rootScope, [{ segment: fieldName }]);
  }

  public static extractFieldName(nodeId: string): string {
    const parts = nodeId.split('/');
    const last = parts[parts.length - 1] ?? '';
    const hashIdx = last.indexOf('#');
    const raw = hashIdx === -1 ? last : last.slice(0, hashIdx);
    return raw.replace(/%2F/g, '/').replace(/%23/g, '#').replace(/%25/g, '%');
  }
}

export type ExprAstNode =
  | { op: 'and' | 'or'; args: ExprAstNode[] }
  | { op: 'not'; arg: ExprAstNode }
  | { op: 'eq' | 'neq'; field: string; value: unknown }
  | { op: 'in'; field: string; values: unknown[] }
  | { op: 'filled' | 'blank'; field: string };

export class ExprAst {
  public static evaluate(node: ExprAstNode | null | undefined, state: Record<string, unknown>, depth = 0): boolean {
    if (!node) return true;
    if (depth > 16) return false;
    switch (node.op) {
      case 'and':
        return (node.args ?? []).every((a) => ExprAst.evaluate(a, state, depth + 1));
      case 'or':
        return (node.args ?? []).some((a) => ExprAst.evaluate(a, state, depth + 1));
      case 'not':
        return !ExprAst.evaluate(node.arg, state, depth + 1);
      case 'eq':
        return state[node.field] === node.value;
      case 'neq':
        return state[node.field] !== node.value;
      case 'in':
        return (node.values ?? []).includes(state[node.field]);
      case 'filled': {
        const v = state[node.field];
        return v !== null && v !== undefined && v !== '';
      }
      case 'blank': {
        const v = state[node.field];
        return v === null || v === undefined || v === '';
      }
      default:
        return true;
    }
  }
}

export type GetFn = (field: string) => unknown;
export interface SetMutation {
  field: string;
  value: unknown;
  triggerHooks: boolean;
}
export type SetFn = ((field: string, value: unknown, shouldCallUpdatedHooks?: boolean) => void) & {
  drainMutations(): SetMutation[];
};

export function createGetSet(form: Record<string, unknown>): { get: GetFn; set: SetFn } {
  const mutations: SetMutation[] = [];
  const get: GetFn = (field: string) => (Object.prototype.hasOwnProperty.call(form, field) ? form[field] : undefined);
  const set = ((field: string, value: unknown, shouldCallUpdatedHooks = false) => {
    form[field] = value;
    mutations.push({ field, value, triggerHooks: shouldCallUpdatedHooks });
  }) as SetFn;
  set.drainMutations = () => {
    const out = [...mutations];
    mutations.length = 0;
    return out;
  };
  return { get, set };
}

export interface FieldDefinition {
  name: string;
  label: string;
  type?: 'text' | 'email' | 'decimal' | 'select' | 'date' | 'textarea' | 'checkbox' | 'repeater' | 'builder' | 'richtext' | 'upload';
  required?: boolean;
  writable?: boolean;
  readonly?: boolean;
  live?: boolean;
  masked?: boolean;
  default?: unknown;
  options?: Record<string, string> | null;
  optionsResource?: string | null;
  optionsLabelColumn?: string;
  rules?: string[];
  visibleWhenAst?: ExprAstNode | null;
  disabledWhenAst?: ExprAstNode | null;
  requiredWhenAst?: ExprAstNode | null;
  afterStateUpdated?: ((state: unknown, get: GetFn, set: SetFn) => void | Promise<void>) | null;
  helperText?: string | null;
  formatKind?: string;
  component?: string | null;
  schema?: FieldDefinition[];
  blocks?: Record<string, FieldDefinition[]>;
  ancestorMutate?: ((form: Record<string, unknown>, journal: MutationJournal) => Record<string, unknown>) | null;
  dehydrated?: boolean;
  minItems?: number;
  maxItems?: number | null;
}

export interface ColumnDefinition {
  name: string;
  label: string;
  formatKind?: string;
  sortable?: boolean;
  searchable?: boolean;
  masked?: boolean;
}

export interface ActionDefinition {
  name: string;
  label: string;
  ability: string;
  requiresConfirmation?: boolean;
  useTransaction?: boolean;
  handler?: ((data: Record<string, unknown>, meta: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>) | null;
  modalType?: 'dialog' | 'confirmation' | 'slide-over' | 'wizard';
  formSchema?: FieldDefinition[];
  steps?: Array<{ id: string; label: string; fields: FieldDefinition[] }>;
  authorizeIndividualRecords?: boolean;
  deselectRecordsAfterCompletion?: boolean;
  allowUrlMount?: boolean;
  mountUsing?: ((data: Record<string, unknown>, record: Record<string, unknown> | null, ctx: RequestContext) => Record<string, unknown>) | null;
  authorizeFn?: ((ctx: RequestContext, record: Record<string, unknown> | null) => Promise<boolean> | boolean) | null;
  successTitle?: string;
}

export interface PageDefinition {
  slug: string;
  label: string;
  navigationGroup?: string | null;
  cluster?: string | null;
  icon?: string | null;
  sort?: number;
  canAccess?: ((ctx: RequestContext) => boolean | Promise<boolean>) | null;
  badge?: ((ctx: RequestContext) => string | number | null | Promise<string | number | null>) | null;
  badgeColor?: string;
  dataProvider?: ((ctx: RequestContext) => Record<string, unknown> | Promise<Record<string, unknown>>) | null;
  breadcrumbs?: Array<{ label: string; route_id: string | null }>;
}

export interface WidgetDefinition {
  id: string;
  kind: 'stats' | 'chart' | 'table' | 'custom';
  label: string;
  lazy?: boolean;
  pollIntervalSeconds?: number | null;
  requiredCapabilities?: string[];
  canView?: ((ctx: RequestContext) => boolean | Promise<boolean>) | null;
  dataProvider?: ((ctx: RequestContext, persistence: PersistencePort, formatter: DisplayFormatter) => Record<string, unknown> | Promise<Record<string, unknown>>) | null;
  sort?: number;
}

export interface ResourceDefinition {
  slug: string;
  label: string;
  pluralLabel: string;
  table: string;
  fields: FieldDefinition[];
  columns: ColumnDefinition[];
  actions?: ActionDefinition[];
  searchableColumns?: string[];
  sortableColumns?: string[];
  requiredCapabilities?: string[];
  mutateBeforePersist?: ((data: Record<string, unknown>, ctx: RequestContext, mode: string) => Record<string, unknown>) | null;
  navigationGroup?: string | null;
  cluster?: string | null;
  navigationSort?: number;
  navigationBadge?: ((ctx: RequestContext) => string | number | null) | null;
  softDeletes?: boolean;
  parentResource?: string | null;
  parentForeignKey?: string | null;
  relationManagers?: Array<Record<string, unknown>>;
  bulkActions?: ActionDefinition[];
  filters?: Array<Record<string, unknown>>;
  summaries?: Array<{ column: string; type: string; label?: string }>;
  layout?: Array<Record<string, unknown>>;
  hydrateRecord?: ((record: Record<string, unknown>, ctx: RequestContext, p: PersistencePort) => Promise<Record<string, unknown>>) | null;
  allowedConstraints?: string[];
  joinRelation?: Record<string, unknown> | null;
  emptyStateHeading?: string | null;
  emptyStateDescription?: string | null;
}

export interface PanelDefinition {
  id: string;
  brandName: string;
  routePrefix?: string;
  schemaDefinitionVersion?: string;
  resources?: Record<string, ResourceDefinition>;
  requiredCapabilities?: string[];
  allowedOrigins?: string[];
  pages?: PageDefinition[];
  navigationGroups?: Array<string | Record<string, unknown>>;
  clusters?: Array<Record<string, unknown>>;
  colors?: Record<string, string>;
  tenancyRequired?: boolean;
  widgets?: WidgetDefinition[];
  plugins?: unknown[];
}

export class PanelRegistry {
  private readonly panels = new Map<string, PanelDefinition>();
  private defaultPanelId: string | null = null;

  public register(panel: PanelDefinition, isDefault = false): this {
    if (this.panels.has(panel.id)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Duplicate panel registration: ${panel.id}`);
    }
    this.panels.set(panel.id, panel);
    if (isDefault) this.defaultPanelId = panel.id;
    return this;
  }

  public get(panelId: string): PanelDefinition {
    const p = this.panels.get(panelId);
    if (!p) throw new ProtocolException('NOT_FOUND', `Unknown panel: ${panelId}`);
    return p;
  }

  public defaultPanel(): PanelDefinition {
    if (!this.defaultPanelId || !this.panels.has(this.defaultPanelId)) {
      throw new ProtocolException('NOT_FOUND', 'No default panel configured.');
    }
    return this.panels.get(this.defaultPanelId)!;
  }

  public ids(): string[] {
    return Array.from(this.panels.keys());
  }
}

export class MutationJournal {
  private readonly _entries: Array<{ op: string; node_id: string; meta?: Record<string, unknown> }> = [];
  private readonly removedPrefixes = new Set<string>();

  public record(op: string, nodeId: string, meta: Record<string, unknown> = {}): void {
    this._entries.push({ op, node_id: nodeId, meta });
    if (op === 'delete') this.removedPrefixes.add(nodeId);
  }

  public isRemoved(nodeId: string): boolean {
    for (const prefix of this.removedPrefixes) {
      if (nodeId === prefix || nodeId.startsWith(`${prefix}/`) || nodeId.startsWith(`${prefix}#`)) {
        return true;
      }
    }
    return false;
  }

  public entries(): Array<{ op: string; node_id: string; meta?: Record<string, unknown> }> {
    return [...this._entries];
  }
}

export class RepeaterStateEngine {
  private seq = 0;

  constructor(private readonly idGenerator?: (seq: number) => string) {}

  public nextItemId(): string {
    this.seq++;
    if (this.idGenerator) return this.idGenerator(this.seq);
    return `item-${this.seq.toString(16).padStart(4, '0')}-${randomHex(6)}`;
  }

  public hydrate(rows: Array<Record<string, unknown>>, depth = 0): Record<string, Record<string, unknown>> {
    if (depth > 5) {
      throw new ProtocolException('INVALID_PAYLOAD', 'Repeater nesting exceeds maximum depth.');
    }
    const out: Record<string, Record<string, unknown>> = {};
    for (const row of rows) {
      const id = typeof row.id === 'string' && row.id !== '' ? row.id : this.nextItemId();
      if (Object.prototype.hasOwnProperty.call(out, id)) {
        throw new ProtocolException('INVALID_PAYLOAD', `Duplicate repeater item_id rejected: ${id}`);
      }
      out[id] = { ...row };
    }
    return out;
  }

  public add(
    items: Record<string, Record<string, unknown>>,
    defaultItem: Record<string, unknown> = {},
    afterKey: string | null = null,
  ): { items: Record<string, Record<string, unknown>>; new_key: string } {
    const newKey = this.nextItemId();
    const newItem = { ...defaultItem, id: newKey };
    if (afterKey === null) {
      return { items: { ...items, [newKey]: newItem }, new_key: newKey };
    }
    if (!Object.prototype.hasOwnProperty.call(items, afterKey)) {
      throw new ProtocolException('NOT_FOUND', `Target repeater item '${afterKey}' not found.`);
    }
    const rebuilt: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of Object.entries(items)) {
      rebuilt[k] = v;
      if (k === afterKey) rebuilt[newKey] = newItem;
    }
    return { items: rebuilt, new_key: newKey };
  }

  public cloneItem(
    items: Record<string, Record<string, unknown>>,
    sourceKey: string,
  ): { items: Record<string, Record<string, unknown>>; new_key: string } {
    if (!Object.prototype.hasOwnProperty.call(items, sourceKey)) {
      throw new ProtocolException('NOT_FOUND', `Target repeater item '${sourceKey}' not found.`);
    }
    const newKey = this.nextItemId();
    return {
      items: { ...items, [newKey]: { ...structuredClone(items[sourceKey]!), id: newKey } },
      new_key: newKey,
    };
  }

  public delete(
    items: Record<string, Record<string, unknown>>,
    itemKey: string,
    journal: MutationJournal,
    containerPath: string,
  ): Record<string, Record<string, unknown>> {
    if (!Object.prototype.hasOwnProperty.call(items, itemKey)) {
      throw new ProtocolException('NOT_FOUND', `Repeater item '${itemKey}' not found.`);
    }
    const copy = { ...items };
    delete copy[itemKey];
    journal.record('delete', `${containerPath}#${NodeId.sanitizeSegment(itemKey)}`);
    return copy;
  }

  public reorder(
    items: Record<string, Record<string, unknown>>,
    orderedKeys: string[],
  ): Record<string, Record<string, unknown>> {
    const unique = new Set(orderedKeys);
    if (orderedKeys.length !== Object.keys(items).length || unique.size !== orderedKeys.length) {
      throw new ProtocolException('INVALID_PAYLOAD', 'Reorder keys must be unique and match current item keys.');
    }
    const reordered: Record<string, Record<string, unknown>> = {};
    for (const k of orderedKeys) {
      if (!Object.prototype.hasOwnProperty.call(items, k)) {
        throw new ProtocolException('NOT_FOUND', `Unknown repeater key in reorder: ${k}`);
      }
      reordered[k] = items[k]!;
    }
    return reordered;
  }
}

export class QueryBuilderValidator {
  public static readonly MAX_DEPTH = 5;
  public static readonly MAX_NODES = 25;
  public static readonly ALLOWED_OPERATORS = new Set([
    'equals', 'not_equals', 'contains', 'starts_with', 'ends_with',
    'gt', 'gte', 'lt', 'lte', 'in', 'is_true', 'is_false', 'before', 'after',
    'has', 'relation_count_gte',
  ]);

  public static assertValid(ast: Record<string, unknown>, allowedConstraints: string[], caps: PersistenceCapabilities): void {
    const counter = { count: 0 };
    QueryBuilderValidator.walk(ast, allowedConstraints, caps, 0, counter);
  }

  private static walk(
    node: Record<string, unknown>,
    allowedConstraints: string[],
    caps: PersistenceCapabilities,
    depth: number,
    counter: { count: number },
  ): void {
    if (depth > QueryBuilderValidator.MAX_DEPTH) {
      throw new ProtocolException('INVALID_PAYLOAD', 'QueryBuilder AST exceeded maximum depth.');
    }
    if (Array.isArray(node.rules)) {
      const comb = String(node.combinator ?? 'and').toLowerCase();
      if (comb !== 'and' && comb !== 'or') {
        throw new ProtocolException('INVALID_PAYLOAD', `Unsupported QueryBuilder combinator: ${comb}`);
      }
      for (const child of node.rules) {
        if (!child || typeof child !== 'object' || Array.isArray(child)) {
          throw new ProtocolException('INVALID_PAYLOAD', 'Invalid QueryBuilder child node.');
        }
        QueryBuilderValidator.walk(child as Record<string, unknown>, allowedConstraints, caps, depth + 1, counter);
      }
      return;
    }

    counter.count++;
    if (counter.count > QueryBuilderValidator.MAX_NODES) {
      throw new ProtocolException('INVALID_PAYLOAD', 'QueryBuilder AST exceeded maximum predicate count.');
    }

    const constraint = String(node.constraint ?? '');
    const operator = String(node.operator ?? '');
    if (!constraint || !allowedConstraints.includes(constraint)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Unsupported QueryBuilder constraint: ${constraint}`);
    }
    if (!QueryBuilderValidator.ALLOWED_OPERATORS.has(operator)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Unsupported QueryBuilder operator: ${operator}`);
    }
    if ((operator === 'has' || operator === 'relation_count_gte') &&
      (!caps.supports('persistence.operations.nested_relation_predicates') || !caps.supports('persistence.operations.relation_aggregates'))) {
      throw new ProtocolException('CAPABILITY_UNSUPPORTED', `Relationship constraint '${constraint}' requires relation_aggregates capability.`);
    }
  }
}

export class RichTextProcessor {
  private static readonly MAX_DEPTH = 16;
  private static readonly ALLOWED_NODES = new Set([
    'doc', 'paragraph', 'heading', 'text', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'attachmentImage',
  ]);
  private static readonly ALLOWED_MARKS = new Set(['bold', 'italic', 'strike', 'code', 'link']);

  constructor(private readonly persistence: PersistencePort) {}

  public async sanitizeAndVerify(ctx: RequestContext, doc: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (doc.type !== 'doc') {
      throw new ProtocolException('VALIDATION_FAILED', 'Rich text document root must be type "doc".');
    }
    return this.sanitizeNode(ctx, doc, 0);
  }

  private async sanitizeNode(ctx: RequestContext, node: Record<string, unknown>, depth: number): Promise<Record<string, unknown>> {
    if (depth > RichTextProcessor.MAX_DEPTH) {
      throw new ProtocolException('VALIDATION_FAILED', 'Rich text document exceeds maximum nesting depth.');
    }
    const type = String(node.type ?? '');
    if (!RichTextProcessor.ALLOWED_NODES.has(type)) {
      throw new ProtocolException('VALIDATION_FAILED', `Disallowed rich text node type: ${type}`);
    }
    const out: Record<string, unknown> = { type };

    if (type === 'text') {
      out.text = String(node.text ?? '');
      if (Array.isArray(node.marks)) {
        const safeMarks: Array<Record<string, unknown>> = [];
        for (const m of node.marks) {
          if (!m || typeof m !== 'object') continue;
          const mt = String((m as Record<string, unknown>).type ?? '');
          if (!RichTextProcessor.ALLOWED_MARKS.has(mt)) continue;
          const mOut: Record<string, unknown> = { type: mt };
          if (mt === 'link') {
            const href = String(((m as Record<string, unknown>).attrs as Record<string, unknown> | undefined)?.href ?? '');
            if (!RichTextProcessor.isSafeHref(href)) {
              throw new ProtocolException('VALIDATION_FAILED', 'Unsafe URL scheme in rich text link.');
            }
            mOut.attrs = { href };
          }
          safeMarks.push(mOut);
        }
        if (safeMarks.length > 0) out.marks = safeMarks;
      }
      return out;
    }

    if (type === 'attachmentImage') {
      const attId = String((node.attrs as Record<string, unknown> | undefined)?.attachment_id ?? '');
      if (!attId) {
        throw new ProtocolException('VALIDATION_FAILED', 'Attachment image missing attachment_id.');
      }
      const rec = await this.persistence.findScopedRecord(ctx, 'attachments', attId);
      if (!rec || !['verified', 'attached'].includes(String(rec.state ?? ''))) {
        throw new ProtocolException('VALIDATION_FAILED', 'Referenced attachment is unauthorized.');
      }
      out.attrs = { attachment_id: attId };
      return out;
    }

    if (type === 'heading' && (node.attrs as Record<string, unknown> | undefined)?.level !== undefined) {
      const lvl = Math.max(1, Math.min(6, Number((node.attrs as Record<string, unknown>).level)));
      out.attrs = { level: lvl };
    }

    if (Array.isArray(node.content)) {
      const children: Array<Record<string, unknown>> = [];
      for (const c of node.content) {
        if (c && typeof c === 'object' && !Array.isArray(c)) {
          children.push(await this.sanitizeNode(ctx, c as Record<string, unknown>, depth + 1));
        }
      }
      out.content = children;
    }

    return out;
  }

  public static isSafeHref(href: string): boolean {
    if (!href || /[\x00-\x20\x7F]/.test(href)) return false;
    if (href.startsWith('/') && !href.startsWith('//')) return true;
    try {
      const url = new URL(href);
      return ['http:', 'https:', 'mailto:'].includes(url.protocol.toLowerCase());
    } catch {
      return false;
    }
  }
}
