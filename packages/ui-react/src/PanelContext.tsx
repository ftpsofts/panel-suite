import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  evaluateExprAst,
  PanelHttpClient,
  type ClientConfig,
  type DraftConflict,
  type ErrorDetail,
  type PanelSnapshot,
  type ProtocolEffect,
} from '@ftpsofts/panel-suite-ui-core';
import { assertValidComponentPack, type UiComponentPack } from './pack.js';
import { DynamicFieldResolver } from './PortalModal.js';

interface PanelContextValue {
  snapshot: PanelSnapshot | null;
  validationErrors: Record<string, string[]>;
  conflicts: Record<string, DraftConflict>;
  toasts: ProtocolEffect[];
  errorBanner: ErrorDetail | null;
  busy: boolean;
  navigate: (routeId: string, recordId?: string | null) => Promise<void>;
  switchTenant: (tenantSlug: string) => Promise<void>;
  getLiveFieldValue: (nodeId: string) => unknown;
  updateField: (nodeId: string, value: unknown, live: boolean) => void;
  focusField: (nodeId: string) => void;
  blurField: (nodeId: string, live: boolean) => void;
  setComposing: (nodeId: string, composing: boolean) => void;
  acceptServerConflict: (nodeId: string) => void;
  reapplyDraftConflict: (nodeId: string) => void;
  queryTable: (params: { search?: string; sort?: string; direction?: 'asc' | 'desc'; page?: number }) => Promise<void>;
  submitForm: () => Promise<void>;
  deleteRecord: (recordId?: string) => Promise<void>;
}

const ReactPanelContext = createContext<PanelContextValue | null>(null);

export function usePanel(): PanelContextValue {
  const ctx = useContext(ReactPanelContext);
  if (!ctx) {
    throw new Error('usePanel must be used inside PanelProvider.');
  }
  return ctx;
}

export interface PanelProviderProps {
  config: ClientConfig;
  initialRoute?: string;
  initialRecordId?: string | null;
  pack: UiComponentPack;
  children?: ReactNode;
}

export function PanelProvider({
  config,
  initialRoute = 'customers.list',
  initialRecordId = null,
  pack,
  children,
}: PanelProviderProps) {
  assertValidComponentPack(pack);

  const [tenant, setTenant] = useState(config.tenant);
  const clientRef = useRef<PanelHttpClient | null>(null);
  if (!clientRef.current || clientRef.current.config.tenant !== tenant || clientRef.current.config.baseUrl !== config.baseUrl) {
    clientRef.current = new PanelHttpClient({ ...config, tenant });
  }

  const [, setVersionTick] = useState(0);
  const [validationErrors, setValidationErrors] = useState<Record<string, string[]>>({});
  const [toasts, setToasts] = useState<ProtocolEffect[]>([]);
  const [errorBanner, setErrorBanner] = useState<ErrorDetail | null>(null);
  const [busy, setBusy] = useState(false);

  const bump = useCallback(() => setVersionTick((n) => n + 1), []);

  const applyEffects = useCallback((effects: ProtocolEffect[], navigateFn: (r: string, id?: string | null) => Promise<void>) => {
    const newToasts = effects.filter((e) => e.type === 'toast');
    if (newToasts.length > 0) {
      setToasts((prev) => [...prev, ...newToasts]);
    }
    const red = effects.find((e) => e.type === 'redirect');
    if (red && typeof red.payload.route_id === 'string') {
      const recId = typeof red.payload.record_id === 'string' ? red.payload.record_id : null;
      void navigateFn(red.payload.route_id, recId);
    }
  }, []);

  const navigate = useCallback(async (routeId: string, recordId: string | null = null) => {
    const client = clientRef.current!;
    setBusy(true);
    setErrorBanner(null);
    setValidationErrors({});
    try {
      const res = await client.bootstrap(routeId, recordId);
      if (res.error) {
        setErrorBanner(res.error);
      }
      bump();
    } finally {
      setBusy(false);
    }
  }, [bump]);

  const switchTenant = useCallback(async (tenantSlug: string) => {
    setTenant(tenantSlug);
    clientRef.current = new PanelHttpClient({ ...config, tenant: tenantSlug });
    await navigate('customers.list', null);
  }, [config, navigate]);

  useEffect(() => {
    void navigate(initialRoute, initialRecordId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateField = useCallback((nodeId: string, value: unknown, live: boolean) => {
    const client = clientRef.current!;
    const seq = client.reconciler.recordLocalEdit(nodeId, value);
    bump();

    if (live) {
      client.reconciler.markSubmitted(nodeId, seq);
      void client.sendIntent('field.update', nodeId, { value }, { editSeq: seq }).then((res) => {
        if (res.error) {
          setErrorBanner(res.error);
        } else {
          setValidationErrors(res.validation_errors ?? {});
        }
        bump();
      });
    }
  }, [bump]);

  const focusField = useCallback((nodeId: string) => {
    clientRef.current!.reconciler.setFocus(nodeId, true);
    bump();
  }, [bump]);

  const blurField = useCallback((nodeId: string, live: boolean) => {
    const client = clientRef.current!;
    client.reconciler.setFocus(nodeId, false);
    const draft = client.reconciler.drafts[nodeId];
    if (live && draft && draft.localSeq > draft.submittedSeq) {
      client.reconciler.markSubmitted(nodeId, draft.localSeq);
      void client.sendIntent('field.blur', nodeId, { value: draft.value }, { editSeq: draft.localSeq }).then(() => bump());
    } else {
      bump();
    }
  }, [bump]);

  const setComposing = useCallback((nodeId: string, composing: boolean) => {
    clientRef.current!.reconciler.setComposing(nodeId, composing);
    bump();
  }, [bump]);

  const acceptServerConflict = useCallback((nodeId: string) => {
    clientRef.current!.reconciler.acceptServerConflict(nodeId);
    bump();
  }, [bump]);

  const reapplyDraftConflict = useCallback((nodeId: string) => {
    const client = clientRef.current!;
    const draft = client.reconciler.drafts[nodeId];
    client.reconciler.reapplyDraftConflict(nodeId);
    if (draft) {
      void client.sendIntent('field.update', nodeId, { value: draft.value }, { editSeq: draft.localSeq }).then(() => bump());
    }
    bump();
  }, [bump]);

  const queryTable = useCallback(async (params: { search?: string; sort?: string; direction?: 'asc' | 'desc'; page?: number }) => {
    const client = clientRef.current!;
    const cur = client.reconciler.acknowledged?.table?.query;
    setBusy(true);
    try {
      const res = await client.sendIntent('table.query', `${client.reconciler.acknowledged?.resource?.slug ?? 'customers'}/table`, {
        search: params.search ?? cur?.search ?? '',
        sort: params.sort ?? cur?.sort ?? 'id',
        direction: params.direction ?? cur?.direction ?? 'asc',
        page: params.page ?? 1,
        per_page: cur?.per_page ?? 15,
      });
      if (res.error) setErrorBanner(res.error);
      bump();
    } finally {
      setBusy(false);
    }
  }, [bump]);

  const submitForm = useCallback(async () => {
    const client = clientRef.current!;
    const snap = client.reconciler.acknowledged;
    if (!snap || !snap.resource) return;

    const data: Record<string, unknown> = {};
    for (const node of snap.schema) {
      if (!node.readonly) {
        data[node.name] = client.reconciler.getLiveValue(node.node_id);
      }
    }
    const target = snap.resource.mode === 'create' ? 'page/actions/create' : 'page/actions/save';
    const idem = `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await client.sendIntent('action.call', target, { data }, { idempotencyKey: idem });
      if (res.error) {
        setErrorBanner(res.error);
      } else {
        setValidationErrors(res.validation_errors ?? {});
        applyEffects(res.effects ?? [], navigate);
      }
      bump();
    } finally {
      setBusy(false);
    }
  }, [applyEffects, bump, navigate]);

  const deleteRecord = useCallback(async (recordId?: string) => {
    const client = clientRef.current!;
    const snap = client.reconciler.acknowledged;
    if (!snap || !snap.resource) return;
    const target = recordId && snap.resource.mode === 'list' ? `table/rows/delete#${recordId}` : 'page/actions/delete';
    const idem = `idem-del-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await client.sendIntent('action.call', target, recordId ? { record_id: recordId } : {}, { idempotencyKey: idem });
      if (res.error) {
        setErrorBanner(res.error);
      } else {
        applyEffects(res.effects ?? [], navigate);
      }
      bump();
    } finally {
      setBusy(false);
    }
  }, [applyEffects, bump, navigate]);

  const snapshot = clientRef.current!.reconciler.acknowledged;
  const conflicts = clientRef.current!.reconciler.conflicts;

  const value = useMemo<PanelContextValue>(() => ({
    snapshot,
    validationErrors,
    conflicts,
    toasts,
    errorBanner,
    busy,
    navigate,
    switchTenant,
    getLiveFieldValue: (nodeId: string) => clientRef.current!.reconciler.getLiveValue(nodeId),
    updateField,
    focusField,
    blurField,
    setComposing,
    acceptServerConflict,
    reapplyDraftConflict,
    queryTable,
    submitForm,
    deleteRecord,
  }), [
    snapshot,
    validationErrors,
    conflicts,
    toasts,
    errorBanner,
    busy,
    navigate,
    switchTenant,
    updateField,
    focusField,
    blurField,
    setComposing,
    acceptServerConflict,
    reapplyDraftConflict,
    queryTable,
    submitForm,
    deleteRecord,
  ]);

  return (
    <ReactPanelContext.Provider value={value}>
      {children ?? <PanelViewport pack={pack} />}
    </ReactPanelContext.Provider>
  );
}

export function PanelViewport({ pack }: { pack: UiComponentPack }) {
  const ctx = usePanel();
  const snap = ctx.snapshot;

  if (!snap) {
    return (
      <div role="status" aria-live="polite" data-testid="panel-loading">
        {ctx.errorBanner ? `Error: ${ctx.errorBanner.message}` : 'Loading Panel Suite...'}
      </div>
    );
  }

  const stateByName: Record<string, unknown> = {};
  for (const node of snap.schema) {
    stateByName[node.name] = ctx.getLiveFieldValue(node.node_id);
  }

  const { PanelShell, TableView, FormContainer } = pack;

  return (
    <PanelShell
      snapshot={snap}
      toasts={ctx.toasts}
      errorBanner={ctx.errorBanner}
      busy={ctx.busy}
      onNavigate={(route, recId) => void ctx.navigate(route, recId)}
      onSwitchTenant={(t) => void ctx.switchTenant(t)}
    >
      {!snap.resource ? (
        <section className="ps-card" data-testid="page-view">
          <h2>{snap.page?.label ?? 'Dashboard'}</h2>
          {snap.widget && (
            <div data-testid={`widget-${snap.widget.id}`}>
              <strong>{snap.widget.label}</strong>
              <pre>{JSON.stringify(snap.widget.data)}</pre>
            </div>
          )}
          {snap.widgets && Object.values(snap.widgets).map((w) => (
            <div key={w.id} data-testid={`widget-${w.id}`}>
              <strong>{w.label}</strong>
              <pre>{JSON.stringify(w.data)}</pre>
            </div>
          ))}
        </section>
      ) : snap.resource.mode === 'list' && snap.table ? (
        <TableView
          columns={snap.table.columns}
          rows={snap.table.rows}
          total={snap.table.total}
          search={snap.table.query.search}
          sort={snap.table.query.sort}
          direction={snap.table.query.direction}
          canCreate={snap.resource.can_create}
          onSearchChange={(q) => void ctx.queryTable({ search: q, page: 1 })}
          onSortChange={(col) =>
            void ctx.queryTable({
              sort: col,
              direction: snap.table?.query.sort === col && snap.table?.query.direction === 'asc' ? 'desc' : 'asc',
            })
          }
          onCreateClick={() => void ctx.navigate(`${snap.resource!.slug}.create`)}
          onEditRow={(id) => void ctx.navigate(`${snap.resource!.slug}.edit`, id)}
          onDeleteRow={(id) => void ctx.deleteRecord(id)}
        />
      ) : (
        <FormContainer
          title={
            snap.resource.mode === 'create'
              ? `Create ${snap.resource.label}`
              : snap.resource.mode === 'view'
                ? `View ${snap.resource.label}`
                : `Edit ${snap.resource.label}`
          }
          mode={snap.resource.mode === 'list' ? 'view' : snap.resource.mode}
          canDelete={snap.resource.can_delete}
          onSubmit={() => void ctx.submitForm()}
          onCancel={() => void ctx.navigate(`${snap.resource!.slug}.list`)}
          onDelete={snap.resource.mode === 'edit' ? () => void ctx.deleteRecord() : undefined}
        >
          {snap.schema.map((field) => {
            if (!evaluateExprAst(field.visible_when, stateByName)) {
              return null;
            }
            return (
              <DynamicFieldResolver
                key={field.node_id}
                pack={pack}
                props={{
                  field,
                  value: ctx.getLiveFieldValue(field.node_id),
                  errors: ctx.validationErrors[`data.${field.name}`] ?? [],
                  conflict: ctx.conflicts[field.node_id],
                  onChange: (val) => ctx.updateField(field.node_id, val, field.live),
                  onFocus: () => ctx.focusField(field.node_id),
                  onBlur: () => ctx.blurField(field.node_id, field.live),
                  onCompositionStart: () => ctx.setComposing(field.node_id, true),
                  onCompositionEnd: () => ctx.setComposing(field.node_id, false),
                  onAcceptServerConflict: () => ctx.acceptServerConflict(field.node_id),
                  onReapplyDraftConflict: () => ctx.reapplyDraftConflict(field.node_id),
                }}
              />
            );
          })}
        </FormContainer>
      )}
    </PanelShell>
  );
}
