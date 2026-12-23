import {
  evaluateExprAst,
  PanelHttpClient,
  type ClientConfig,
  type DraftConflict,
  type ErrorDetail,
  type IntentResponse,
  type PanelSnapshot,
  type ProtocolEffect,
  type SchemaFieldNode,
} from '@ftpsofts/panel-suite-ui-core';

export interface SveltePanelState {
  snapshot: PanelSnapshot | null;
  validationErrors: Record<string, string[]>;
  conflicts: Record<string, DraftConflict>;
  toasts: ProtocolEffect[];
  errorBanner: ErrorDetail | null;
  busy: boolean;
  tick: number;
}

export function createPanelController(
  config: ClientConfig,
  options?: { initialEnvelope?: IntentResponse | null },
) {
  let client = new PanelHttpClient(config);
  let state: SveltePanelState = {
    snapshot: null,
    validationErrors: {},
    conflicts: {},
    toasts: [],
    errorBanner: null,
    busy: false,
    tick: 0,
  };

  const listeners = new Set<(s: SveltePanelState) => void>();
  const emit = () => {
    state = {
      ...state,
      snapshot: client.reconciler.acknowledged,
      conflicts: { ...client.reconciler.conflicts },
      tick: state.tick + 1,
    };
    for (const fn of listeners) fn(state);
  };

  if (options?.initialEnvelope) {
    client.instanceId = options.initialEnvelope.instance_id;
    client.schemaDefinitionVersion = options.initialEnvelope.schema_definition_version;
    client.reconciler.applyResponse(options.initialEnvelope);
    state.snapshot = client.reconciler.acknowledged;
  }

  const applyEffects = async (effects: ProtocolEffect[]) => {
    const added = effects.filter((e) => e.type === 'toast');
    if (added.length > 0) {
      state = { ...state, toasts: [...state.toasts, ...added] };
    }
    const red = effects.find((e) => e.type === 'redirect');
    if (red && typeof red.payload.route_id === 'string') {
      const recId = typeof red.payload.record_id === 'string' ? red.payload.record_id : null;
      await navigate(red.payload.route_id, recId);
    }
  };

  const navigate = async (routeId: string, recordId: string | null = null) => {
    state = { ...state, busy: true, errorBanner: null, validationErrors: {} };
    emit();
    try {
      const res = await client.bootstrap(routeId, recordId);
      if (res.error) state = { ...state, errorBanner: res.error };
    } finally {
      state = { ...state, busy: false };
      emit();
    }
  };

  const switchTenant = async (tenantSlug: string) => {
    const currentRoute = client.reconciler.acknowledged?.route_id ?? 'customers.list';
    client = new PanelHttpClient({ ...config, tenant: tenantSlug });
    await navigate(currentRoute, null);
  };

  const flushFieldUpdate = async (nodeId: string, val: unknown, seq: number) => {
    try {
      client.reconciler.markSubmitted(nodeId, seq);
      const res = await client.sendIntent('field.update', nodeId, { value: val }, { editSeq: seq });
      if (res.error) state = { ...state, errorBanner: res.error };
      await applyEffects(res.effects ?? []);
      emit();
    } catch (e) {
      state = { ...state, errorBanner: { code: 'NETWORK_ERROR', message: String(e), retryable: true } };
      emit();
    }
  };

  const updateField = (nodeId: string, value: unknown, live: boolean) => {
    const seq = client.reconciler.recordLocalEdit(nodeId, value);
    emit();
    if (live && !client.reconciler.drafts[nodeId]?.composing) {
      void flushFieldUpdate(nodeId, value, seq);
    }
  };

  const focusField = (nodeId: string) => {
    client.reconciler.setFocus(nodeId, true);
    emit();
  };

  const blurField = (nodeId: string, live: boolean) => {
    client.reconciler.setFocus(nodeId, false);
    emit();
    const d = client.reconciler.drafts[nodeId];
    if (live && d && d.localSeq > d.submittedSeq && !d.composing) {
      void flushFieldUpdate(nodeId, d.value, d.localSeq);
    }
  };

  const setComposing = (nodeId: string, composing: boolean) => {
    client.reconciler.setComposing(nodeId, composing);
    emit();
  };

  const acceptServerConflict = (nodeId: string) => {
    client.reconciler.acceptServerConflict(nodeId);
    emit();
  };

  const reapplyDraftConflict = (nodeId: string) => {
    client.reconciler.reapplyDraftConflict(nodeId);
    const d = client.reconciler.drafts[nodeId];
    emit();
    if (d) {
      void flushFieldUpdate(nodeId, d.value, d.localSeq);
    }
  };

  const queryTable = async (params: { search?: string; sort?: string; direction?: 'asc' | 'desc'; page?: number }) => {
    state = { ...state, busy: true, errorBanner: null };
    emit();
    try {
      const res = await client.sendIntent('table.query', 'customers/table', params as Record<string, unknown>);
      if (res.error) state = { ...state, errorBanner: res.error };
    } finally {
      state = { ...state, busy: false };
      emit();
    }
  };

  const submitForm = async () => {
    const ack = client.reconciler.acknowledged;
    if (!ack?.resource) return;
    const targetId = ack.resource.mode === 'create' ? 'page/actions/create' : 'page/actions/save';
    const formData: Record<string, unknown> = {};
    for (const n of ack.schema ?? []) {
      formData[n.name] = client.reconciler.getLiveValue(n.node_id) ?? '';
    }
    state = { ...state, busy: true, errorBanner: null, validationErrors: {} };
    emit();
    try {
      const res = await client.sendIntent(
        'action.call',
        targetId,
        { data: formData },
        { idempotencyKey: `svelte-${Date.now()}-${Math.random().toString(36).slice(2)}` },
      );
      if (res.validation_errors && Object.keys(res.validation_errors).length > 0) {
        state = { ...state, validationErrors: res.validation_errors };
      }
      if (res.error) state = { ...state, errorBanner: res.error };
      await applyEffects(res.effects ?? []);
    } finally {
      state = { ...state, busy: false };
      emit();
    }
  };

  const deleteRecord = async (recordId?: string) => {
    const target = recordId ? `table/rows/delete#${recordId}` : 'page/actions/delete';
    state = { ...state, busy: true, errorBanner: null };
    emit();
    try {
      const res = await client.sendIntent(
        'action.call',
        target,
        recordId ? { record_id: recordId } : {},
        { idempotencyKey: `svelte-del-${Date.now()}-${Math.random().toString(36).slice(2)}` },
      );
      if (res.error) state = { ...state, errorBanner: res.error };
      await applyEffects(res.effects ?? []);
    } finally {
      state = { ...state, busy: false };
      emit();
    }
  };

  const getLiveFieldValue = (nodeId: string) => client.reconciler.getLiveValue(nodeId);

  const visibleSchema = (): SchemaFieldNode[] => {
    const schema = client.reconciler.acknowledged?.schema ?? [];
    const valuesByName: Record<string, unknown> = {};
    for (const n of schema) valuesByName[n.name] = getLiveFieldValue(n.node_id) ?? '';
    return schema.filter((f) => (!f.visible_when ? true : Boolean(evaluateExprAst(f.visible_when, valuesByName))));
  };

  return {
    subscribe(fn: (s: SveltePanelState) => void) {
      listeners.add(fn);
      fn(state);
      return () => listeners.delete(fn);
    },
    navigate,
    switchTenant,
    getLiveFieldValue,
    updateField,
    focusField,
    blurField,
    setComposing,
    acceptServerConflict,
    reapplyDraftConflict,
    queryTable,
    submitForm,
    deleteRecord,
    visibleSchema,
    reconciler: client.reconciler,
  };
}
