import type { Component } from 'vue';
import type {
  DraftConflict,
  ErrorDetail,
  PanelSnapshot,
  ProtocolEffect,
  SchemaFieldNode,
  TableColumnMeta,
  TableRowModel,
} from '@ftpsofts/panel-suite-ui-core';

export interface VueFieldControlProps {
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

export interface VueTableViewProps {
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

export interface VuePanelShellProps {
  snapshot: PanelSnapshot;
  toasts: ProtocolEffect[];
  errorBanner: ErrorDetail | null;
  busy: boolean;
  onNavigate: (routeId: string, recordId?: string | null) => void;
  onSwitchTenant: (tenantSlug: string) => void;
}

export interface VueFormContainerProps {
  title: string;
  mode: 'create' | 'edit' | 'view';
  onSubmit: () => void;
  onCancel: () => void;
  onDelete?: () => void;
  canDelete: boolean;
}

export type VueLazyFieldLoader = () => Promise<{ default: Component }>;

export interface VueComponentPack {
  id: string;
  PanelShell: Component<VuePanelShellProps>;
  TableView: Component<VueTableViewProps>;
  FormContainer: Component<VueFormContainerProps>;
  FieldControl: Component<VueFieldControlProps>;
  components?: Record<string, Component>;
  lazyComponents?: Record<string, VueLazyFieldLoader>;
  allowedDynamicComponents?: string[];
}

export function assertValidVuePack(pack: Partial<VueComponentPack>): asserts pack is VueComponentPack {
  const required: Array<keyof VueComponentPack> = ['id', 'PanelShell', 'TableView', 'FormContainer', 'FieldControl'];
  for (const key of required) {
    if (!pack[key]) {
      throw new Error(`Missing required Vue UI component adapter in pack: ${key}`);
    }
  }
}

export function definePanelUI(pack: VueComponentPack): VueComponentPack {
  assertValidVuePack(pack);
  return pack;
}

export function composeVuePack(
  base: VueComponentPack,
  overrides: {
    id?: string;
    components?: Record<string, Component>;
    lazyComponents?: Record<string, VueLazyFieldLoader>;
    allowedDynamicComponents?: string[];
  },
): VueComponentPack {
  return definePanelUI({
    ...base,
    id: overrides.id ?? `${base.id}+mixed`,
    components: { ...(base.components ?? {}), ...(overrides.components ?? {}) },
    lazyComponents: { ...(base.lazyComponents ?? {}), ...(overrides.lazyComponents ?? {}) },
    allowedDynamicComponents: overrides.allowedDynamicComponents ?? base.allowedDynamicComponents,
  });
}
