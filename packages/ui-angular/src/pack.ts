import { InjectionToken, type Type } from '@angular/core';
import type {
  DraftConflict,
  ErrorDetail,
  IntentResponse,
  PanelSnapshot,
  ProtocolEffect,
  SchemaFieldNode,
  TableColumnMeta,
  TableRowModel,
} from '@ftpsofts/panel-suite-ui-core';

export interface AngularFieldContext {
  field: SchemaFieldNode;
  value: unknown;
  errors: string[];
  conflict?: DraftConflict;
  onChange: (v: unknown) => void;
  onFocus: () => void;
  onBlur: () => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onAcceptServerConflict: () => void;
  onReapplyDraftConflict: () => void;
}

export interface AngularTableContext {
  columns: TableColumnMeta[];
  rows: TableRowModel[];
  total: number;
  search: string;
  sort: string;
  direction: 'asc' | 'desc';
  canCreate: boolean;
  onSearchChange: (q: string) => void;
  onSortChange: (col: string) => void;
  onCreateClick: () => void;
  onEditRow: (id: string) => void;
  onDeleteRow: (id: string) => void;
}

export interface AngularShellContext {
  snapshot: PanelSnapshot;
  pack: AngularComponentPack;
  toasts: ProtocolEffect[];
  errorBanner: ErrorDetail | null;
  busy: boolean;
  hasTable: boolean;
  hasForm: boolean;
  onNavigate: (routeId: string, recordId?: string | null) => void;
  onSwitchTenant: (tenantSlug: string) => void;
}

export interface AngularFormContext {
  title: string;
  mode: 'create' | 'edit' | 'view';
  fields: SchemaFieldNode[];
  pack: AngularComponentPack;
  resolveFieldContext: (field: SchemaFieldNode) => AngularFieldContext;
  onSubmit: () => void;
  onCancel: () => void;
  onDelete?: () => void;
  canDelete: boolean;
}

export const PANEL_SHELL_CONTEXT = new InjectionToken<AngularShellContext>('PANEL_SHELL_CONTEXT');
export const PANEL_TABLE_CONTEXT = new InjectionToken<AngularTableContext>('PANEL_TABLE_CONTEXT');
export const PANEL_FORM_CONTEXT = new InjectionToken<AngularFormContext>('PANEL_FORM_CONTEXT');
export const PANEL_FIELD_CONTEXT = new InjectionToken<AngularFieldContext>('PANEL_FIELD_CONTEXT');
export const PANEL_INITIAL_ENVELOPE = new InjectionToken<IntentResponse | null>('PANEL_INITIAL_ENVELOPE');

export type AngularLazyFieldLoader = () => Promise<{ default: Type<unknown> }>;

export interface AngularComponentPack {
  id: string;
  PanelShell: Type<unknown>;
  TableView: Type<unknown>;
  FormContainer: Type<unknown>;
  FieldControl: Type<unknown>;
  components?: Record<string, Type<unknown>>;
  lazyComponents?: Record<string, AngularLazyFieldLoader>;
  allowedDynamicComponents?: string[];
}

export function assertValidAngularPack(pack: Partial<AngularComponentPack>): asserts pack is AngularComponentPack {
  const required: Array<keyof AngularComponentPack> = ['id', 'PanelShell', 'TableView', 'FormContainer', 'FieldControl'];
  for (const key of required) {
    if (!pack[key]) {
      throw new Error(`Missing required Angular UI component adapter in pack: ${key}`);
    }
  }
}

export function definePanelUI(pack: AngularComponentPack): AngularComponentPack {
  assertValidAngularPack(pack);
  return pack;
}

export function composeAngularPack(
  base: AngularComponentPack,
  overrides: {
    id?: string;
    components?: Record<string, Type<unknown>>;
    lazyComponents?: Record<string, AngularLazyFieldLoader>;
    allowedDynamicComponents?: string[];
  },
): AngularComponentPack {
  return definePanelUI({
    ...base,
    id: overrides.id ?? `${base.id}+mixed`,
    components: { ...(base.components ?? {}), ...(overrides.components ?? {}) },
    lazyComponents: { ...(base.lazyComponents ?? {}), ...(overrides.lazyComponents ?? {}) },
    allowedDynamicComponents: overrides.allowedDynamicComponents ?? base.allowedDynamicComponents,
  });
}
