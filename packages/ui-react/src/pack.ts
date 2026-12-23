import type { ComponentType, ReactNode } from 'react';
import type {
  DraftConflict,
  ErrorDetail,
  PanelSnapshot,
  ProtocolEffect,
  SchemaFieldNode,
  TableColumnMeta,
  TableRowModel,
} from '@ftpsofts/panel-suite-ui-core';

export interface FieldControlProps {
  field: SchemaFieldNode;
  value: unknown;
  errors: string[];
  conflict?: DraftConflict;
  onChange: (value: unknown) => void;
  onFocus: () => void;
  onBlur: () => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onAcceptServerConflict: () => void;
  onReapplyDraftConflict: () => void;
}

export interface TableViewProps {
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

export interface PanelShellProps {
  snapshot: PanelSnapshot;
  toasts: ProtocolEffect[];
  errorBanner: ErrorDetail | null;
  busy: boolean;
  onNavigate: (routeId: string, recordId?: string | null) => void;
  onSwitchTenant: (tenantSlug: string) => void;
  children: ReactNode;
}

export interface FormContainerProps {
  title: string;
  mode: 'create' | 'edit' | 'view';
  onSubmit: () => void;
  onCancel: () => void;
  onDelete?: () => void;
  canDelete: boolean;
  children: ReactNode;
}

export type FieldComponentOverride = ComponentType<FieldControlProps>;
export type LazyFieldLoader = () => Promise<{ default: FieldComponentOverride }>;

export interface UiComponentPack {
  id: string;
  PanelShell: (props: PanelShellProps) => ReactNode;
  TableView: (props: TableViewProps) => ReactNode;
  FormContainer: (props: FormContainerProps) => ReactNode;
  FieldControl: (props: FieldControlProps) => ReactNode;
  components?: Record<string, FieldComponentOverride>;
  lazyComponents?: Record<string, LazyFieldLoader>;
  allowedDynamicComponents?: string[];
}

export function assertValidComponentPack(pack: Partial<UiComponentPack>): asserts pack is UiComponentPack {
  const required: Array<keyof UiComponentPack> = ['id', 'PanelShell', 'TableView', 'FormContainer', 'FieldControl'];
  for (const key of required) {
    if (!pack[key]) {
      throw new Error(`Missing required UI component adapter in pack: ${key}`);
    }
  }
}

export function composeComponentPack(
  base: UiComponentPack,
  overrides: {
    id?: string;
    components?: Record<string, FieldComponentOverride>;
    lazyComponents?: Record<string, LazyFieldLoader>;
    allowedDynamicComponents?: string[];
  },
): UiComponentPack {
  return {
    ...base,
    id: overrides.id ?? `${base.id}+mixed`,
    components: { ...(base.components ?? {}), ...(overrides.components ?? {}) },
    lazyComponents: { ...(base.lazyComponents ?? {}), ...(overrides.lazyComponents ?? {}) },
    allowedDynamicComponents: overrides.allowedDynamicComponents ?? base.allowedDynamicComponents,
  };
}
