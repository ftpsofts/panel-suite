import {
  computed,
  defineComponent,
  h,
  inject,
  onMounted,
  provide,
  ref,
  shallowRef,
  type InjectionKey,
  type PropType,
} from 'vue';
import {
  evaluateExprAst,
  PanelHttpClient,
  type ClientConfig,
  type DraftConflict,
  type ErrorDetail,
  type IntentResponse,
  type PanelSnapshot,
  type ProtocolEffect,
} from '@ftpsofts/panel-suite-ui-core';
import { assertValidVuePack, type VueComponentPack } from './pack.js';
import { DynamicFieldResolver } from './PortalModal.js';

export interface VuePanelContextValue {
  snapshot: () => PanelSnapshot | null;
  validationErrors: () => Record<string, string[]>;
  conflicts: () => Record<string, DraftConflict>;
  toasts: () => ProtocolEffect[];
  errorBanner: () => ErrorDetail | null;
  busy: () => boolean;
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

const VUE_PANEL_KEY: InjectionKey<VuePanelContextValue> = Symbol('panel-suite-vue-ctx');

export function usePanel(): VuePanelContextValue {
  const ctx = inject(VUE_PANEL_KEY);
  if (!ctx) {
    throw new Error('usePanel() must be called inside <PanelProvider>.');
  }
  return ctx;
}

export const PanelProvider = defineComponent({
  name: 'PanelProvider',
  props: {
    config: { type: Object as PropType<ClientConfig>, required: true },
    pack: { type: Object as PropType<VueComponentPack>, required: true },
    initialRoute: { type: String, default: 'customers.list' },
    initialRecordId: { type: String as PropType<string | null>, default: null },
    initialEnvelope: { type: Object as PropType<IntentResponse | null>, default: null },
  },
  setup(props, { slots }) {
    assertValidVuePack(props.pack);

    const tenant = ref(props.config.tenant);
    const client = shallowRef(new PanelHttpClient({ ...props.config, tenant: tenant.value }));
    const tick = ref(0);
    const validationErrors = ref<Record<string, string[]>>({});
    const toasts = ref<ProtocolEffect[]>([]);
    const errorBanner = ref<ErrorDetail | null>(null);
    const busy = ref(false);
    const bump = () => {
      tick.value += 1;
    };

    if (props.initialEnvelope) {
      client.value.instanceId = props.initialEnvelope.instance_id;
      client.value.schemaDefinitionVersion = props.initialEnvelope.schema_definition_version;
      client.value.reconciler.applyResponse(props.initialEnvelope);
    }

    const applyEffects = async (effects: ProtocolEffect[]) => {
      const added = effects.filter((e) => e.type === 'toast');
      if (added.length > 0) {
        toasts.value = [...toasts.value, ...added];
      }
      const red = effects.find((e) => e.type === 'redirect');
      if (red && typeof red.payload.route_id === 'string') {
        const recId = typeof red.payload.record_id === 'string' ? red.payload.record_id : null;
        await navigate(red.payload.route_id, recId);
      }
    };

    const navigate = async (routeId: string, recordId: string | null = null) => {
      busy.value = true;
      errorBanner.value = null;
      validationErrors.value = {};
      try {
        const res = await client.value.bootstrap(routeId, recordId);
        if (res.error) errorBanner.value = res.error;
        bump();
      } finally {
        busy.value = false;
      }
    };

    const switchTenant = async (tenantSlug: string) => {
      tenant.value = tenantSlug;
      client.value = new PanelHttpClient({ ...props.config, tenant: tenantSlug });
      await navigate(client.value.reconciler.acknowledged?.route_id ?? 'customers.list', null);
    };

    onMounted(() => {
      if (!props.initialEnvelope) {
        void navigate(props.initialRoute, props.initialRecordId);
      }
    });

    const getLiveFieldValue = (nodeId: string) => client.value.reconciler.getLiveValue(nodeId);

    const flushFieldUpdate = async (nodeId: string, val: unknown, seq: number) => {
      try {
        client.value.reconciler.markSubmitted(nodeId, seq);
        const res = await client.value.sendIntent(
          'field.update',
          nodeId,
          { value: val },
          { editSeq: seq },
        );
        if (res.error) errorBanner.value = res.error;
        await applyEffects(res.effects ?? []);
        bump();
      } catch (e) {
        errorBanner.value = { code: 'NETWORK_ERROR', message: String(e), retryable: true };
      }
    };

    const updateField = (nodeId: string, value: unknown, live: boolean) => {
      const seq = client.value.reconciler.recordLocalEdit(nodeId, value);
      bump();
      if (live && !client.value.reconciler.drafts[nodeId]?.composing) {
        void flushFieldUpdate(nodeId, value, seq);
      }
    };

    const focusField = (nodeId: string) => {
      client.value.reconciler.setFocus(nodeId, true);
      bump();
    };

    const blurField = (nodeId: string, live: boolean) => {
      client.value.reconciler.setFocus(nodeId, false);
      bump();
      const d = client.value.reconciler.drafts[nodeId];
      if (live && d && d.localSeq > d.submittedSeq && !d.composing) {
        void flushFieldUpdate(nodeId, d.value, d.localSeq);
      }
    };

    const setComposing = (nodeId: string, composing: boolean) => {
      client.value.reconciler.setComposing(nodeId, composing);
      bump();
    };

    const acceptServerConflict = (nodeId: string) => {
      client.value.reconciler.acceptServerConflict(nodeId);
      bump();
    };

    const reapplyDraftConflict = (nodeId: string) => {
      client.value.reconciler.reapplyDraftConflict(nodeId);
      const d = client.value.reconciler.drafts[nodeId];
      bump();
      if (d) {
        void flushFieldUpdate(nodeId, d.value, d.localSeq);
      }
    };

    const queryTable = async (params: { search?: string; sort?: string; direction?: 'asc' | 'desc'; page?: number }) => {
      busy.value = true;
      errorBanner.value = null;
      try {
        const res = await client.value.sendIntent('table.query', 'customers/table', params as Record<string, unknown>);
        if (res.error) errorBanner.value = res.error;
        bump();
      } finally {
        busy.value = false;
      }
    };

    const submitForm = async () => {
      const ack = client.value.reconciler.acknowledged;
      if (!ack?.resource) return;
      const mode = ack.resource.mode;
      const targetId = mode === 'create' ? 'page/actions/create' : 'page/actions/save';
      const formData: Record<string, unknown> = {};
      for (const node of ack.schema ?? []) {
        formData[node.name] = client.value.reconciler.getLiveValue(node.node_id) ?? '';
      }
      busy.value = true;
      errorBanner.value = null;
      validationErrors.value = {};
      try {
        const res = await client.value.sendIntent(
          'action.call',
          targetId,
          { data: formData },
          { idempotencyKey: `vue-${Date.now()}-${Math.random().toString(36).slice(2)}` },
        );
        if (res.validation_errors && Object.keys(res.validation_errors).length > 0) {
          validationErrors.value = res.validation_errors;
        }
        if (res.error) errorBanner.value = res.error;
        await applyEffects(res.effects ?? []);
        bump();
      } finally {
        busy.value = false;
      }
    };

    const deleteRecord = async (recordId?: string) => {
      const target = recordId ? `table/rows/delete#${recordId}` : 'page/actions/delete';
      busy.value = true;
      errorBanner.value = null;
      try {
        const res = await client.value.sendIntent(
          'action.call',
          target,
          recordId ? { record_id: recordId } : {},
          { idempotencyKey: `vue-del-${Date.now()}-${Math.random().toString(36).slice(2)}` },
        );
        if (res.error) errorBanner.value = res.error;
        await applyEffects(res.effects ?? []);
        bump();
      } finally {
        busy.value = false;
      }
    };

    const ctxValue: VuePanelContextValue = {
      snapshot: () => {
        void tick.value;
        return client.value.reconciler.acknowledged;
      },
      validationErrors: () => validationErrors.value,
      conflicts: () => {
        void tick.value;
        return client.value.reconciler.conflicts;
      },
      toasts: () => toasts.value,
      errorBanner: () => errorBanner.value,
      busy: () => busy.value,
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
    };
    provide(VUE_PANEL_KEY, ctxValue);

    const snapComp = computed(() => {
      void tick.value;
      return client.value.reconciler.acknowledged;
    });

    return () => {
      const snapshot = snapComp.value;
      if (!snapshot) {
        return h('div', { class: 'ps-loading', 'data-testid': 'panel-loading' }, 'Loading panel...');
      }

      const bodyChildren: ReturnType<typeof h>[] = [];
      if (snapshot.table && snapshot.resource?.mode === 'list') {
        const q = snapshot.table.query;
        bodyChildren.push(
          h(props.pack.TableView, {
            columns: snapshot.table.columns,
            rows: snapshot.table.rows,
            total: snapshot.table.total,
            search: q.search,
            sort: q.sort,
            direction: q.direction,
            canCreate: snapshot.resource.can_create,
            onSearchChange: (search: string) => void queryTable({ search, page: 1 }),
            onSortChange: (col: string) =>
              void queryTable({
                sort: col,
                direction: q.sort === col && q.direction === 'asc' ? 'desc' : 'asc',
              }),
            onCreateClick: () => void navigate(`${snapshot.resource!.slug}.create`, null),
            onEditRow: (id: string) => void navigate(`${snapshot.resource!.slug}.edit`, id),
            onDeleteRow: (id: string) => void deleteRecord(id),
          }),
        );
      } else if (snapshot.schema && snapshot.resource) {
        const mode = snapshot.resource.mode === 'list' ? 'edit' : snapshot.resource.mode;
        const label = snapshot.resource.label;
        const heading = mode === 'create' ? `Create ${label}` : mode === 'view' ? `View ${label}` : `Edit ${label}`;
        const formValuesByName: Record<string, unknown> = {};
        for (const n of snapshot.schema) {
          formValuesByName[n.name] = getLiveFieldValue(n.node_id) ?? '';
        }

        const fieldNodes = snapshot.schema
          .filter((field) => {
            if (field.visible_when) {
              return Boolean(evaluateExprAst(field.visible_when, formValuesByName));
            }
            return true;
          })
          .map((field) => {
            const val = getLiveFieldValue(field.node_id) ?? field.formatted?.raw ?? '';
            const errs = validationErrors.value[`data.${field.name}`] ?? [];
            const conflict = client.value.reconciler.conflicts[field.node_id];
            return h(DynamicFieldResolver, {
              key: field.node_id,
              pack: props.pack,
              fieldProps: {
                field,
                value: val,
                errors: errs,
                conflict,
                onChange: (nextVal: unknown) => updateField(field.node_id, nextVal, field.live),
                onFocus: () => focusField(field.node_id),
                onBlur: () => blurField(field.node_id, field.live),
                onCompositionStart: () => setComposing(field.node_id, true),
                onCompositionEnd: () => setComposing(field.node_id, false),
                onAcceptServerConflict: () => acceptServerConflict(field.node_id),
                onReapplyDraftConflict: () => reapplyDraftConflict(field.node_id),
              },
            });
          });

        bodyChildren.push(
          h(
            props.pack.FormContainer,
            {
              title: heading,
              mode,
              canDelete: snapshot.resource.can_delete,
              onSubmit: () => void submitForm(),
              onCancel: () => void navigate(`${snapshot.resource!.slug}.list`, null),
              onDelete: () => void deleteRecord(),
            },
            { default: () => fieldNodes },
          ),
        );
      }

      if (slots.default) {
        bodyChildren.push(...slots.default());
      }

      return h(
        props.pack.PanelShell,
        {
          snapshot,
          toasts: toasts.value,
          errorBanner: errorBanner.value,
          busy: busy.value,
          onNavigate: (r: string, id?: string | null) => void navigate(r, id ?? null),
          onSwitchTenant: (t: string) => void switchTenant(t),
        },
        { default: () => bodyChildren },
      );
    };
  },
});
