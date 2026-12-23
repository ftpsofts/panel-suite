import {
  Injectable,
  Injector,
  signal,
  computed,
  Component,
  Input,
  OnInit,
  OnChanges,
  OnDestroy,
  ElementRef,
  ViewChild,
  type OnInit as OnInitType,
  type Type,
} from '@angular/core';
import { CommonModule, NgComponentOutlet } from '@angular/common';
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
import {
  assertValidAngularPack,
  PANEL_FIELD_CONTEXT,
  PANEL_FORM_CONTEXT,
  PANEL_SHELL_CONTEXT,
  PANEL_TABLE_CONTEXT,
  type AngularComponentPack,
  type AngularFieldContext,
  type AngularFormContext,
  type AngularShellContext,
  type AngularTableContext,
} from './pack.js';

@Injectable()
export class PanelClientService {
  private client: PanelHttpClient | null = null;
  private config: ClientConfig | null = null;
  readonly snapshot = signal<PanelSnapshot | null>(null);
  readonly validationErrors = signal<Record<string, string[]>>({});
  readonly conflicts = signal<Record<string, DraftConflict>>({});
  readonly toasts = signal<ProtocolEffect[]>([]);
  readonly errorBanner = signal<ErrorDetail | null>(null);
  readonly busy = signal<boolean>(false);
  readonly draftTick = signal<number>(0);

  init(config: ClientConfig, initialEnvelope?: IntentResponse | null): void {
    this.config = { ...config };
    this.client = new PanelHttpClient(this.config);
    if (initialEnvelope) {
      this.client.instanceId = initialEnvelope.instance_id;
      this.client.schemaDefinitionVersion = initialEnvelope.schema_definition_version;
      this.client.reconciler.applyResponse(initialEnvelope);
      this.syncFromReconciler();
    }
  }

  private syncFromReconciler(): void {
    if (!this.client) return;
    this.snapshot.set(this.client.reconciler.acknowledged);
    this.conflicts.set({ ...this.client.reconciler.conflicts });
    this.draftTick.update((n) => n + 1);
  }

  private async applyEffects(effects: ProtocolEffect[]): Promise<void> {
    const added = effects.filter((e) => e.type === 'toast');
    if (added.length > 0) {
      this.toasts.update((prev) => [...prev, ...added]);
    }
    const red = effects.find((e) => e.type === 'redirect');
    if (red && typeof red.payload.route_id === 'string') {
      const recId = typeof red.payload.record_id === 'string' ? red.payload.record_id : null;
      await this.navigate(red.payload.route_id, recId);
    }
  }

  async navigate(routeId: string, recordId: string | null = null): Promise<void> {
    if (!this.client) return;
    this.busy.set(true);
    this.errorBanner.set(null);
    this.validationErrors.set({});
    try {
      const res = await this.client.bootstrap(routeId, recordId);
      if (res.error) this.errorBanner.set(res.error);
      this.syncFromReconciler();
    } finally {
      this.busy.set(false);
    }
  }

  async switchTenant(tenantSlug: string): Promise<void> {
    if (!this.config) return;
    const currentRoute = this.client?.reconciler.acknowledged?.route_id ?? 'customers.list';
    this.config = { ...this.config, tenant: tenantSlug };
    this.client = new PanelHttpClient(this.config);
    await this.navigate(currentRoute, null);
  }

  getLiveFieldValue(nodeId: string): unknown {
    this.draftTick();
    return this.client?.reconciler.getLiveValue(nodeId);
  }

  private async flushFieldUpdate(nodeId: string, val: unknown, seq: number): Promise<void> {
    if (!this.client) return;
    try {
      this.client.reconciler.markSubmitted(nodeId, seq);
      const res = await this.client.sendIntent('field.update', nodeId, { value: val }, { editSeq: seq });
      if (res.error) this.errorBanner.set(res.error);
      await this.applyEffects(res.effects ?? []);
      this.syncFromReconciler();
    } catch (e) {
      this.errorBanner.set({ code: 'NETWORK_ERROR', message: String(e), retryable: true });
    }
  }

  updateField(nodeId: string, value: unknown, live: boolean): void {
    if (!this.client) return;
    const seq = this.client.reconciler.recordLocalEdit(nodeId, value);
    this.syncFromReconciler();
    if (live && !this.client.reconciler.drafts[nodeId]?.composing) {
      void this.flushFieldUpdate(nodeId, value, seq);
    }
  }

  focusField(nodeId: string): void {
    this.client?.reconciler.setFocus(nodeId, true);
    this.syncFromReconciler();
  }

  blurField(nodeId: string, live: boolean): void {
    if (!this.client) return;
    this.client.reconciler.setFocus(nodeId, false);
    this.syncFromReconciler();
    const d = this.client.reconciler.drafts[nodeId];
    if (live && d && d.localSeq > d.submittedSeq && !d.composing) {
      void this.flushFieldUpdate(nodeId, d.value, d.localSeq);
    }
  }

  setComposing(nodeId: string, composing: boolean): void {
    this.client?.reconciler.setComposing(nodeId, composing);
    this.syncFromReconciler();
  }

  acceptServerConflict(nodeId: string): void {
    this.client?.reconciler.acceptServerConflict(nodeId);
    this.syncFromReconciler();
  }

  reapplyDraftConflict(nodeId: string): void {
    if (!this.client) return;
    this.client.reconciler.reapplyDraftConflict(nodeId);
    const d = this.client.reconciler.drafts[nodeId];
    this.syncFromReconciler();
    if (d) {
      void this.flushFieldUpdate(nodeId, d.value, d.localSeq);
    }
  }

  async queryTable(params: { search?: string; sort?: string; direction?: 'asc' | 'desc'; page?: number }): Promise<void> {
    if (!this.client) return;
    this.busy.set(true);
    this.errorBanner.set(null);
    try {
      const res = await this.client.sendIntent('table.query', 'customers/table', params as Record<string, unknown>);
      if (res.error) this.errorBanner.set(res.error);
      this.syncFromReconciler();
    } finally {
      this.busy.set(false);
    }
  }

  async submitForm(): Promise<void> {
    if (!this.client) return;
    const ack = this.client.reconciler.acknowledged;
    if (!ack?.resource) return;
    const targetId = ack.resource.mode === 'create' ? 'page/actions/create' : 'page/actions/save';
    const formData: Record<string, unknown> = {};
    for (const n of ack.schema ?? []) {
      formData[n.name] = this.client.reconciler.getLiveValue(n.node_id) ?? '';
    }
    this.busy.set(true);
    this.errorBanner.set(null);
    this.validationErrors.set({});
    try {
      const res = await this.client.sendIntent(
        'action.call',
        targetId,
        { data: formData },
        { idempotencyKey: `ng-${Date.now()}-${Math.random().toString(36).slice(2)}` },
      );
      if (res.validation_errors && Object.keys(res.validation_errors).length > 0) {
        this.validationErrors.set(res.validation_errors);
      }
      if (res.error) this.errorBanner.set(res.error);
      await this.applyEffects(res.effects ?? []);
      this.syncFromReconciler();
    } finally {
      this.busy.set(false);
    }
  }

  async deleteRecord(recordId?: string): Promise<void> {
    if (!this.client) return;
    const target = recordId ? `table/rows/delete#${recordId}` : 'page/actions/delete';
    this.busy.set(true);
    this.errorBanner.set(null);
    try {
      const res = await this.client.sendIntent(
        'action.call',
        target,
        recordId ? { record_id: recordId } : {},
        { idempotencyKey: `ng-del-${Date.now()}-${Math.random().toString(36).slice(2)}` },
      );
      if (res.error) this.errorBanner.set(res.error);
      await this.applyEffects(res.effects ?? []);
      this.syncFromReconciler();
    } finally {
      this.busy.set(false);
    }
  }

  applyServerResponseForTest(res: IntentResponse): void {
    this.client?.reconciler.applyResponse(res);
    this.syncFromReconciler();
  }
}

@Component({
  selector: 'ps-dynamic-field-outlet',
  standalone: true,
  imports: [CommonModule, NgComponentOutlet],
  template: `
    @if (resolvedComp(); as comp) {
      <ng-container *ngComponentOutlet="comp; injector: fieldInjector" />
    } @else {
      <div class="ps-helper">Loading component {{ field.component }}...</div>
    }
  `,
})
export class DynamicFieldOutletComponent implements OnInit, OnChanges {
  @Input({ required: true }) pack!: AngularComponentPack;
  @Input({ required: true }) field!: SchemaFieldNode;
  @Input({ required: true }) fieldCtx!: AngularFieldContext;

  readonly resolvedComp = signal<Type<unknown> | null>(null);
  private readonly ctxSig = signal<AngularFieldContext | null>(null);
  private readonly liveCtx: AngularFieldContext = (() => {
    const getCtx = () => this.ctxSig()!;
    return {
      get field() {
        return getCtx().field;
      },
      get value() {
        return getCtx().value;
      },
      get errors() {
        return getCtx().errors;
      },
      get conflict() {
        return getCtx().conflict;
      },
      onChange: (v) => getCtx().onChange(v),
      onFocus: () => getCtx().onFocus(),
      onBlur: () => getCtx().onBlur(),
      onCompositionStart: () => getCtx().onCompositionStart(),
      onCompositionEnd: () => getCtx().onCompositionEnd(),
      onAcceptServerConflict: () => getCtx().onAcceptServerConflict(),
      onReapplyDraftConflict: () => getCtx().onReapplyDraftConflict(),
    };
  })();

  readonly fieldInjector = Injector.create({
    providers: [{ provide: PANEL_FIELD_CONTEXT, useValue: this.liveCtx }],
  });

  ngOnInit(): void {
    this.ctxSig.set(this.fieldCtx);
    this.resolve();
  }

  ngOnChanges(): void {
    this.ctxSig.set(this.fieldCtx);
    this.resolve();
  }

  private resolve(): void {
    const compKey = this.field.component;
    if (!compKey) {
      this.resolvedComp.set(this.pack.FieldControl);
      return;
    }
    const eager = this.pack.components?.[compKey];
    if (eager) {
      this.resolvedComp.set(eager);
      return;
    }
    const allowed = this.pack.allowedDynamicComponents ?? [];
    const loader = this.pack.lazyComponents?.[compKey];
    if (allowed.includes(compKey) && loader) {
      void loader().then((m) => this.resolvedComp.set(m.default));
      return;
    }
    throw new Error(`Unregistered or disallowed Angular dynamic component adapter: ${compKey}`);
  }
}

@Component({
  selector: 'ps-accessible-modal',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (open) {
      <div
        class="ps-portal-backdrop"
        [style.z-index]="'var(--ps-z-modal-' + stackLevel + ', ' + (1300 + stackLevel * 10) + ')'"
        (click)="onBackdropClick($event)"
      >
        <div
          #dialogEl
          role="dialog"
          aria-modal="true"
          [attr.aria-label]="title"
          class="ps-modal-dialog"
          [attr.data-testid]="stackLevel > 0 ? 'a11y-modal-stack-' + stackLevel : 'a11y-modal'"
          tabindex="-1"
        >
          <div class="ps-modal-header">
            <h2>{{ title }}</h2>
            <button
              type="button"
              aria-label="Close modal"
              [attr.data-testid]="stackLevel > 0 ? 'modal-close-' + stackLevel : 'modal-close'"
              (click)="close()"
            >
              Close
            </button>
          </div>
          <div class="ps-modal-body"><ng-content /></div>
        </div>
      </div>
    }
  `,
})
export class AccessibleModalComponent implements OnChanges, OnDestroy {
  @Input() open = false;
  @Input() title = '';
  @Input() stackLevel = 0;
  @Input() onClose: () => void = () => {};
  @ViewChild('dialogEl') dialogEl?: ElementRef<HTMLDivElement>;

  private prevFocus: HTMLElement | null = null;
  private boundKeydown = (e: KeyboardEvent) => this.handleKeydown(e);

  ngOnChanges(): void {
    if (typeof document === 'undefined') return;
    if (this.open) {
      this.prevFocus = document.activeElement as HTMLElement | null;
      document.addEventListener('keydown', this.boundKeydown);
      setTimeout(() => this.focusables()[0]?.focus(), 0);
    } else {
      document.removeEventListener('keydown', this.boundKeydown);
      this.prevFocus?.focus?.();
    }
  }

  ngOnDestroy(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.boundKeydown);
    }
  }

  close(): void {
    this.onClose();
  }

  onBackdropClick(e: MouseEvent): void {
    if (e.target === e.currentTarget) this.close();
  }

  private focusables(): HTMLElement[] {
    const el = this.dialogEl?.nativeElement;
    if (!el) return [];
    return Array.from(el.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'));
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (!this.open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.key === 'Tab') {
      const list = this.focusables();
      if (list.length === 0) return;
      const first = list[0]!;
      const last = list[list.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }
}

@Component({
  selector: 'ps-panel-host',
  standalone: true,
  imports: [CommonModule, NgComponentOutlet],
  providers: [PanelClientService],
  template: `
    @if (svc.snapshot(); as snap) {
      <ng-container *ngComponentOutlet="pack.PanelShell; injector: shellInjector()" />
    } @else {
      <div class="ps-loading" data-testid="panel-loading">Loading panel...</div>
    }
  `,
})
export class PanelHostComponent implements OnInitType {
  @Input({ required: true }) config!: ClientConfig;
  @Input({ required: true }) pack!: AngularComponentPack;
  @Input() initialRoute = 'customers.list';
  @Input() initialRecordId: string | null = null;
  @Input() initialEnvelope: IntentResponse | null = null;

  constructor(
    public readonly svc: PanelClientService,
    private readonly parentInjector: Injector,
  ) {}

  ngOnInit(): void {
    assertValidAngularPack(this.pack);
    this.svc.init(this.config, this.initialEnvelope);
    if (!this.initialEnvelope && typeof window !== 'undefined') {
      void this.svc.navigate(this.initialRoute, this.initialRecordId);
    }
  }

  private readonly shellData = computed<AngularShellContext>(() => {
    const snap = this.svc.snapshot()!;
    const hasTable = Boolean(snap?.table && snap?.resource?.mode === 'list');
    const hasForm = Boolean(!hasTable && snap?.schema && snap?.resource);
    return {
      snapshot: snap,
      pack: this.pack,
      toasts: this.svc.toasts(),
      errorBanner: this.svc.errorBanner(),
      busy: this.svc.busy(),
      hasTable,
      hasForm,
      onNavigate: (r, id) => void this.svc.navigate(r, id ?? null),
      onSwitchTenant: (t) => void this.svc.switchTenant(t),
    };
  });

  private readonly tableData = computed<AngularTableContext | null>(() => {
    const snap = this.svc.snapshot();
    if (!snap?.table || snap.resource?.mode !== 'list') return null;
    const q = snap.table.query;
    return {
      columns: snap.table.columns,
      rows: snap.table.rows,
      total: snap.table.total,
      search: q.search,
      sort: q.sort,
      direction: q.direction,
      canCreate: snap.resource.can_create,
      onSearchChange: (search) => void this.svc.queryTable({ search, page: 1 }),
      onSortChange: (col) =>
        void this.svc.queryTable({ sort: col, direction: q.sort === col && q.direction === 'asc' ? 'desc' : 'asc' }),
      onCreateClick: () => void this.svc.navigate(`${snap.resource!.slug}.create`, null),
      onEditRow: (id) => void this.svc.navigate(`${snap.resource!.slug}.edit`, id),
      onDeleteRow: (id) => void this.svc.deleteRecord(id),
    };
  });

  private readonly formData = computed<AngularFormContext | null>(() => {
    const snap = this.svc.snapshot();
    if (!snap || (snap.table && snap.resource?.mode === 'list') || !snap.schema || !snap.resource) {
      return null;
    }
    const mode = snap.resource.mode === 'list' ? 'edit' : snap.resource.mode;
    const label = snap.resource.label;
    const heading = mode === 'create' ? `Create ${label}` : mode === 'view' ? `View ${label}` : `Edit ${label}`;
    const valuesByName: Record<string, unknown> = {};
    for (const n of snap.schema) {
      valuesByName[n.name] = this.svc.getLiveFieldValue(n.node_id) ?? '';
    }
    const visibleFields = snap.schema.filter((f) => (!f.visible_when ? true : Boolean(evaluateExprAst(f.visible_when, valuesByName))));
    const valErrs = this.svc.validationErrors();
    const confMap = this.svc.conflicts();

    return {
      title: heading,
      mode,
      fields: visibleFields,
      pack: this.pack,
      canDelete: snap.resource.can_delete,
      onSubmit: () => void this.svc.submitForm(),
      onCancel: () => void this.svc.navigate(`${snap.resource!.slug}.list`, null),
      onDelete: () => void this.svc.deleteRecord(),
      resolveFieldContext: (field): AngularFieldContext => ({
        field,
        value: this.svc.getLiveFieldValue(field.node_id) ?? field.formatted?.raw ?? '',
        errors: valErrs[`data.${field.name}`] ?? [],
        conflict: confMap[field.node_id],
        onChange: (v) => this.svc.updateField(field.node_id, v, field.live),
        onFocus: () => this.svc.focusField(field.node_id),
        onBlur: () => this.svc.blurField(field.node_id, field.live),
        onCompositionStart: () => this.svc.setComposing(field.node_id, true),
        onCompositionEnd: () => this.svc.setComposing(field.node_id, false),
        onAcceptServerConflict: () => this.svc.acceptServerConflict(field.node_id),
        onReapplyDraftConflict: () => this.svc.reapplyDraftConflict(field.node_id),
      }),
    };
  });

  private cachedShellInjector: Injector | null = null;

  readonly shellInjector = computed(() => {
    const snap = this.svc.snapshot();
    if (!snap) return this.parentInjector;
    if (this.cachedShellInjector) return this.cachedShellInjector;
    const getShell = () => this.shellData();
    const getTbl = () => this.tableData();
    const getFrm = () => this.formData();

    const shellProxy: AngularShellContext = {
      get snapshot() { return getShell().snapshot; },
      get pack() { return getShell().pack; },
      get toasts() { return getShell().toasts; },
      get errorBanner() { return getShell().errorBanner; },
      get busy() { return getShell().busy; },
      get hasTable() { return getShell().hasTable; },
      get hasForm() { return getShell().hasForm; },
      onNavigate: (r, id) => getShell().onNavigate(r, id),
      onSwitchTenant: (t) => getShell().onSwitchTenant(t),
    };

    const tableProxy: AngularTableContext = {
      get columns() { return getTbl()!.columns; },
      get rows() { return getTbl()!.rows; },
      get total() { return getTbl()!.total; },
      get search() { return getTbl()!.search; },
      get sort() { return getTbl()!.sort; },
      get direction() { return getTbl()!.direction; },
      get canCreate() { return getTbl()!.canCreate; },
      onSearchChange: (q) => getTbl()!.onSearchChange(q),
      onSortChange: (col) => getTbl()!.onSortChange(col),
      onCreateClick: () => getTbl()!.onCreateClick(),
      onEditRow: (id) => getTbl()!.onEditRow(id),
      onDeleteRow: (id) => getTbl()!.onDeleteRow(id),
    };

    const formProxy: AngularFormContext = {
      get title() { return getFrm()!.title; },
      get mode() { return getFrm()!.mode; },
      get fields() { return getFrm()!.fields; },
      get pack() { return getFrm()!.pack; },
      get canDelete() { return getFrm()!.canDelete; },
      onSubmit: () => getFrm()!.onSubmit(),
      onCancel: () => getFrm()!.onCancel(),
      onDelete: () => getFrm()!.onDelete?.(),
      resolveFieldContext: (f) => getFrm()!.resolveFieldContext(f),
    };

    this.cachedShellInjector = Injector.create({
      providers: [
        { provide: PANEL_SHELL_CONTEXT, useValue: shellProxy },
        { provide: PANEL_TABLE_CONTEXT, useValue: tableProxy },
        { provide: PANEL_FORM_CONTEXT, useValue: formProxy },
      ],
      parent: this.parentInjector,
    });
    return this.cachedShellInjector;
  });
}
