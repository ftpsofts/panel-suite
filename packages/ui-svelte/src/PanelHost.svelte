<script lang="ts">
  import { onMount } from 'svelte';
  import type { ClientConfig, IntentResponse } from '@ftpsofts/panel-suite-ui-core';
  import { createPanelController } from './controller.js';
  import { assertValidSveltePack, type SvelteComponentPack } from './pack.js';

  interface Props {
    config: ClientConfig;
    pack: SvelteComponentPack;
    initialRoute?: string;
    initialRecordId?: string | null;
    initialEnvelope?: IntentResponse | null;
  }

  let { config, pack, initialRoute = 'customers.list', initialRecordId = null, initialEnvelope = null }: Props = $props();
  assertValidSveltePack(pack);

  const ctrl = createPanelController(config, { initialEnvelope });
  let snapState = $state<ReturnType<typeof ctrl.subscribe> extends () => void ? never : any>({
    snapshot: initialEnvelope?.snapshot ?? null,
    validationErrors: {},
    conflicts: {},
    toasts: [],
    errorBanner: null,
    busy: false,
    tick: 0,
  });

  ctrl.subscribe((s) => {
    snapState = s;
  });

  onMount(() => {
    if (!initialEnvelope) {
      void ctrl.navigate(initialRoute, initialRecordId);
    }
  });

  const visibleFields = $derived.by(() => {
    void snapState.tick;
    return ctrl.visibleSchema();
  });

  let lazyResolved = $state<Record<string, any>>({});
  $effect(() => {
    for (const f of visibleFields) {
      const k = f.component;
      if (k && !pack.components?.[k] && (pack.allowedDynamicComponents ?? []).includes(k) && pack.lazyComponents?.[k] && !lazyResolved[k]) {
        void pack.lazyComponents[k]!().then((mod) => {
          lazyResolved = { ...lazyResolved, [k]: mod.default };
        });
      }
    }
  });

  function resolveComponent(compKey: string | null | undefined) {
    if (!compKey) return pack.FieldControl;
    if (pack.components?.[compKey]) return pack.components[compKey];
    const allowed = pack.allowedDynamicComponents ?? [];
    if (allowed.includes(compKey) && pack.lazyComponents?.[compKey]) {
      return lazyResolved[compKey] ?? null;
    }
    throw new Error(`Unregistered or disallowed Svelte dynamic component adapter: ${compKey}`);
  }
</script>

{#if !snapState.snapshot}
  <div class="ps-loading" data-testid="panel-loading">Loading panel...</div>
{:else}
  {@const snapshot = snapState.snapshot}
  {@const Shell = pack.PanelShell}
  {@const TableComp = pack.TableView}
  {@const FormComp = pack.FormContainer}
  <Shell
    {snapshot}
    toasts={snapState.toasts}
    errorBanner={snapState.errorBanner}
    busy={snapState.busy}
    onNavigate={(r: string, id?: string | null) => void ctrl.navigate(r, id ?? null)}
    onSwitchTenant={(t: string) => void ctrl.switchTenant(t)}
  >
    {#if snapshot.table && snapshot.resource?.mode === 'list'}
      {@const q = snapshot.table.query}
      <TableComp
        columns={snapshot.table.columns}
        rows={snapshot.table.rows}
        total={snapshot.table.total}
        search={q.search}
        sort={q.sort}
        direction={q.direction}
        canCreate={snapshot.resource.can_create}
        onSearchChange={(search: string) => void ctrl.queryTable({ search, page: 1 })}
        onSortChange={(col: string) => void ctrl.queryTable({ sort: col, direction: q.sort === col && q.direction === 'asc' ? 'desc' : 'asc' })}
        onCreateClick={() => void ctrl.navigate(`${snapshot.resource!.slug}.create`, null)}
        onEditRow={(id: string) => void ctrl.navigate(`${snapshot.resource!.slug}.edit`, id)}
        onDeleteRow={(id: string) => void ctrl.deleteRecord(id)}
      />
    {:else if snapshot.schema && snapshot.resource}
      {@const mode = snapshot.resource.mode === 'list' ? 'edit' : snapshot.resource.mode}
      {@const heading = mode === 'create' ? `Create ${snapshot.resource.label}` : mode === 'view' ? `View ${snapshot.resource.label}` : `Edit ${snapshot.resource.label}`}
      <FormComp
        title={heading}
        {mode}
        canDelete={snapshot.resource.can_delete}
        onSubmit={() => void ctrl.submitForm()}
        onCancel={() => void ctrl.navigate(`${snapshot.resource!.slug}.list`, null)}
        onDelete={() => void ctrl.deleteRecord()}
      >
        {#each visibleFields as field (field.node_id)}
          {@const _t = snapState.tick}
          {@const val = (_t >= 0 ? ctrl.getLiveFieldValue(field.node_id) : undefined) ?? field.formatted?.raw ?? ''}
          {@const errors = snapState.validationErrors[`data.${field.name}`] ?? []}
          {@const conflict = snapState.conflicts[field.node_id]}
          {@const ResolvedComp = resolveComponent(field.component)}
          {@const fieldHandlers = {
            field,
            value: val,
            errors,
            conflict,
            onChange: (v: unknown) => ctrl.updateField(field.node_id, v, field.live),
            onFocus: () => ctrl.focusField(field.node_id),
            onBlur: () => ctrl.blurField(field.node_id, field.live),
            onCompositionStart: () => ctrl.setComposing(field.node_id, true),
            onCompositionEnd: () => ctrl.setComposing(field.node_id, false),
            onAcceptServerConflict: () => ctrl.acceptServerConflict(field.node_id),
            onReapplyDraftConflict: () => ctrl.reapplyDraftConflict(field.node_id),
          }}
          {#if ResolvedComp}
            <ResolvedComp {...fieldHandlers} />
          {:else}
            <div class="ps-helper">Loading component {field.component}...</div>
          {/if}
        {/each}
      </FormComp>
    {/if}
  </Shell>
{/if}
