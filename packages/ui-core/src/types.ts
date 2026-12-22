export type SyncMode = 'patch' | 'snapshot' | 'noop';

export type ServerMutationCause =
  | 'normalization'
  | 'reactive_callback'
  | 'structural_removal'
  | 'permission_revoked'
  | 'security_reset'
  | 'concurrent_server_update';

export interface FormattedValue {
  display: string;
  raw?: string | number | boolean | null;
  masked?: boolean;
  format_meta?: {
    locale?: string;
    timezone?: string;
    currency?: string;
    precision?: number;
    kind?: string;
  };
}

export interface ExprAstNode {
  op: 'and' | 'or' | 'not' | 'eq' | 'neq' | 'in' | 'filled' | 'blank';
  args?: ExprAstNode[];
  arg?: ExprAstNode;
  field?: string;
  value?: unknown;
  values?: unknown[];
}

export interface SchemaFieldNode {
  node_id: string;
  name: string;
  label: string;
  type: 'text' | 'email' | 'decimal' | 'select' | 'date' | 'textarea' | 'checkbox' | 'repeater' | 'builder' | 'richtext' | 'upload';
  component?: string | null;
  required: boolean;
  readonly: boolean;
  live: boolean;
  masked: boolean;
  options: Record<string, string> | null;
  visible_when: ExprAstNode | null;
  disabled_when?: ExprAstNode | null;
  required_when?: ExprAstNode | null;
  helper_text: string | null;
  formatted: FormattedValue;
}

export interface TableColumnMeta {
  name: string;
  label: string;
  sortable: boolean;
  searchable: boolean;
}

export interface TableRowModel {
  id: string;
  deleted_at?: string | null;
  can_edit: boolean;
  can_delete: boolean;
  cells: Record<string, FormattedValue>;
}

export interface PanelSnapshot {
  panel: {
    id: string;
    brand_name: string;
    colors?: Record<string, string>;
    tenant: { id: string; slug: string; name: string; currency: string } | null;
    actor: { id: string; roles: string[] };
    locale: string;
    timezone: string;
  };
  navigation: Array<{
    slug: string;
    label: string;
    route_id: string;
    group?: string | null;
    cluster?: string | null;
    badge?: string | number | null;
    active: boolean;
  }>;
  breadcrumbs?: Array<{ label: string; route_id: string | null }>;
  route_id: string;
  page?: {
    slug: string;
    label: string;
    cluster?: string | null;
    data: Record<string, unknown>;
  };
  widgets?: Record<string, { id: string; kind: string; label: string; lazy: boolean; poll_interval_seconds?: number | null; data: unknown }>;
  widget?: { id: string; kind: string; label: string; lazy: boolean; poll_interval_seconds?: number | null; data: Record<string, unknown> };
  resource: {
    slug: string;
    label: string;
    plural_label: string;
    mode: 'list' | 'create' | 'edit' | 'view';
    record_id: string | null;
    can_create: boolean;
    can_delete: boolean;
  } | null;
  table?: {
    columns: TableColumnMeta[];
    visible_columns?: string[];
    selected_ids?: string[];
    query: { search: string; sort: string; direction: 'asc' | 'desc'; page: number; per_page: number };
    total: number;
    rows: TableRowModel[];
    groups?: Record<string, string[]>;
    summaries?: Record<string, unknown>;
    empty_state?: { heading: string; description: string };
  };
  relations?: Record<string, { attached: Array<Record<string, unknown>>; unattached: Array<Record<string, unknown>> }>;
  mounted_actions?: Array<Record<string, unknown>>;
  search?: { query: string; results: Record<string, Array<Record<string, unknown>>> };
  layout?: Array<Record<string, unknown>>;
  schema: SchemaFieldNode[];
  fields: Record<string, unknown>;
}

export interface Rfc6902Operation {
  op: 'add' | 'remove' | 'replace' | 'move' | 'copy' | 'test';
  path: string;
  from?: string;
  value?: unknown;
}

export interface ServerMutation {
  path: string;
  cause: ServerMutationCause;
  revision: number;
  originating_intent: string;
}

export interface ProtocolEffect {
  effect_id: string;
  type: 'toast' | 'redirect' | 'modal.open' | 'modal.close' | 'download.grant' | 'draft.clear' | 'resync.required' | 'event.dispatch';
  payload: Record<string, unknown>;
}

export interface ErrorDetail {
  code: string;
  message: string;
  retryable: boolean;
}

export interface IntentRequest {
  protocol_version: '1.0.0';
  request_id: string;
  panel_id: string;
  instance_id: string;
  schema_definition_version: string;
  base_revision: number;
  operation:
    | 'bootstrap'
    | 'field.update'
    | 'field.blur'
    | 'repeater.add'
    | 'repeater.add_between'
    | 'repeater.clone'
    | 'repeater.delete'
    | 'repeater.reorder'
    | 'action.mount'
    | 'action.step'
    | 'action.call'
    | 'action.cancel'
    | 'table.query'
    | 'table.select'
    | 'table.reorder'
    | 'search.query'
    | 'upload.grant'
    | 'upload.finalize'
    | 'resync'
    | 'ping';
  target_id: string;
  edit_seq?: number;
  idempotency_key?: string;
  required_capabilities?: string[];
  payload: Record<string, unknown>;
}

export interface IntentResponse {
  protocol_version: string;
  request_id: string;
  instance_id: string;
  revision: number;
  schema_definition_version: string;
  ack_edit_seq?: Record<string, number>;
  sync_mode: SyncMode;
  patch?: Rfc6902Operation[];
  snapshot?: PanelSnapshot;
  validation_errors: Record<string, string[]>;
  server_mutations: ServerMutation[];
  effects: ProtocolEffect[];
  error?: ErrorDetail;
}
