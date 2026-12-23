import { Component, Inject, Optional } from '@angular/core';
import { CommonModule, NgComponentOutlet } from '@angular/common';
import {
  DynamicFieldOutletComponent,
  PANEL_FIELD_CONTEXT,
  PANEL_FORM_CONTEXT,
  PANEL_SHELL_CONTEXT,
  PANEL_TABLE_CONTEXT,
  definePanelUI,
  type AngularFieldContext,
  type AngularFormContext,
  type AngularShellContext,
  type AngularTableContext,
} from '@ftpsofts/panel-suite-ui-angular';

@Component({
  selector: 'ps-ng-native-shell',
  standalone: true,
  imports: [CommonModule, NgComponentOutlet],
  template: `
    <div class="ps-shell ps-layer-ng-native" data-testid="panel-shell">
      <aside class="ps-sidebar" aria-label="Primary navigation">
        <div class="ps-brand" data-testid="panel-brand">{{ shell.snapshot.panel.brand_name }}</div>
        <div class="ps-tenant-switcher">
          <label for="ps-tenant-select">Tenant</label>
          <select
            id="ps-tenant-select"
            data-testid="tenant-switcher"
            [value]="shell.snapshot.panel.tenant?.slug ?? ''"
            (change)="onTenantSelect($event)"
          >
            <option value="acme-north">Acme North</option>
            <option value="beta-south">Beta South</option>
          </select>
        </div>
        <nav class="ps-nav">
          @for (item of shell.snapshot.navigation; track item.slug) {
            <button
              type="button"
              [attr.data-testid]="'nav-' + item.slug"
              [class]="item.active ? 'ps-nav-item ps-nav-active' : 'ps-nav-item'"
              [attr.aria-current]="item.active ? 'page' : null"
              (click)="shell.onNavigate(item.route_id)"
            >
              {{ item.label }}
            </button>
          }
        </nav>
      </aside>
      <main class="ps-main">
        @if (shell.busy) {
          <div class="ps-busy" role="status" aria-live="polite" data-testid="busy-indicator">Syncing...</div>
        }
        @if (shell.errorBanner; as err) {
          <div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner">
            <strong>{{ err.code }}:</strong> {{ err.message }}
          </div>
        }
        @if (shell.toasts.length > 0) {
          <div class="ps-toasts" aria-live="polite" data-testid="toast-list">
            @for (t of shell.toasts.slice(-3); track t.effect_id) {
              <div class="ps-toast">{{ t.payload['title'] ?? 'Done' }}</div>
            }
          </div>
        }
        @if (shell.hasTable && tbl) {
          <ng-container *ngComponentOutlet="shell.pack.TableView" />
        }
        @if (shell.hasForm && frm) {
          <ng-container *ngComponentOutlet="shell.pack.FormContainer" />
        }
      </main>
    </div>
  `,
})
export class AngularNativeShellComponent {
  constructor(
    @Inject(PANEL_SHELL_CONTEXT) public readonly shell: AngularShellContext,
    @Optional() @Inject(PANEL_TABLE_CONTEXT) public readonly tbl: AngularTableContext | null,
    @Optional() @Inject(PANEL_FORM_CONTEXT) public readonly frm: AngularFormContext | null,
  ) {}

  onTenantSelect(e: Event): void {
    this.shell.onSwitchTenant((e.target as HTMLSelectElement).value);
  }
}

@Component({
  selector: 'ps-ng-native-table',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="ps-card" data-testid="table-view">
      <div class="ps-toolbar">
        <input
          type="search"
          aria-label="Search records"
          data-testid="table-search"
          placeholder="Search..."
          [value]="tbl.search"
          (input)="onSearch($event)"
        />
        @if (tbl.canCreate) {
          <button type="button" class="ps-btn-primary" data-testid="btn-create" (click)="tbl.onCreateClick()">New Record</button>
        }
      </div>
      <table class="ps-table">
        <thead>
          <tr>
            @for (col of tbl.columns; track col.name) {
              <th>
                @if (col.sortable) {
                  <button type="button" class="ps-sort-btn" (click)="tbl.onSortChange(col.name)">
                    {{ col.label }} {{ tbl.sort === col.name ? (tbl.direction === 'asc' ? '↑' : '↓') : '' }}
                  </button>
                } @else {
                  {{ col.label }}
                }
              </th>
            }
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          @for (row of tbl.rows; track row.id) {
            <tr [attr.data-testid]="'row-' + row.id">
              @for (col of tbl.columns; track col.name) {
                <td [attr.data-testid]="'cell-' + row.id + '-' + col.name">{{ row.cells[col.name]?.display ?? '' }}</td>
              }
              <td class="ps-row-actions">
                @if (row.can_edit) {
                  <button type="button" class="ps-btn-secondary" [attr.data-testid]="'edit-' + row.id" (click)="tbl.onEditRow(row.id)">Edit</button>
                }
                @if (row.can_delete) {
                  <button type="button" class="ps-btn-danger" [attr.data-testid]="'delete-' + row.id" (click)="tbl.onDeleteRow(row.id)">Delete</button>
                }
              </td>
            </tr>
          }
        </tbody>
      </table>
      <div class="ps-table-footer" data-testid="table-total">Total: {{ tbl.total }}</div>
    </section>
  `,
})
export class AngularNativeTableComponent {
  constructor(@Inject(PANEL_TABLE_CONTEXT) public readonly tbl: AngularTableContext) {}

  onSearch(e: Event): void {
    this.tbl.onSearchChange((e.target as HTMLInputElement).value);
  }
}

@Component({
  selector: 'ps-ng-native-form',
  standalone: true,
  imports: [CommonModule, DynamicFieldOutletComponent],
  template: `
    <form class="ps-card ps-form" data-testid="resource-form" (submit)="handleSubmit($event)">
      <h2>{{ frm.title }}</h2>
      <div class="ps-form-fields">
        @for (field of frm.fields; track field.node_id) {
          <ps-dynamic-field-outlet
            [pack]="frm.pack"
            [field]="field"
            [fieldCtx]="frm.resolveFieldContext(field)"
          />
        }
      </div>
      <div class="ps-form-actions">
        @if (frm.mode !== 'view') {
          <button type="submit" class="ps-btn-primary" data-testid="btn-save">
            {{ frm.mode === 'create' ? 'Create' : 'Save Changes' }}
          </button>
        }
        <button type="button" class="ps-btn-secondary" data-testid="btn-cancel" (click)="frm.onCancel()">Back</button>
        @if (frm.mode === 'edit' && frm.canDelete && frm.onDelete) {
          <button type="button" class="ps-btn-danger" data-testid="btn-delete" (click)="frm.onDelete()">Delete</button>
        }
      </div>
    </form>
  `,
})
export class AngularNativeFormComponent {
  constructor(@Inject(PANEL_FORM_CONTEXT) public readonly frm: AngularFormContext) {}

  handleSubmit(e: Event): void {
    e.preventDefault();
    this.frm.onSubmit();
  }
}

@Component({
  selector: 'ps-ng-native-field',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="ps-field" [attr.data-testid]="'field-wrap-' + ctx.field.name">
      <label [attr.for]="'field-' + ctx.field.name">
        {{ ctx.field.label }}@if (ctx.field.required) {<span aria-hidden="true"> *</span>}
      </label>
      @if (isMasked) {
        <div [id]="'field-' + ctx.field.name" class="ps-masked-val" [attr.data-testid]="'masked-' + ctx.field.name">
          {{ ctx.field.formatted?.display ?? '' }}
        </div>
      } @else if (ctx.field.type === 'select') {
        <select
          [id]="'field-' + ctx.field.name"
          [attr.data-testid]="'input-' + ctx.field.name"
          [value]="strVal"
          [disabled]="ctx.field.readonly"
          (focus)="ctx.onFocus()"
          (blur)="ctx.onBlur()"
          (change)="onSelectChange($event)"
        >
          <option value="">Select...</option>
          @for (entry of optionEntries; track entry[0]) {
            <option [value]="entry[0]">{{ entry[1] }}</option>
          }
        </select>
      } @else if (ctx.field.type === 'textarea') {
        <textarea
          [id]="'field-' + ctx.field.name"
          [attr.data-testid]="'input-' + ctx.field.name"
          [value]="strVal"
          [readOnly]="ctx.field.readonly"
          (focus)="ctx.onFocus()"
          (blur)="ctx.onBlur()"
          (compositionstart)="ctx.onCompositionStart()"
          (compositionend)="ctx.onCompositionEnd()"
          (input)="onTextInput($event)"
        ></textarea>
      } @else {
        <input
          [id]="'field-' + ctx.field.name"
          [type]="ctx.field.type === 'email' ? 'email' : ctx.field.type === 'date' ? 'date' : 'text'"
          [attr.data-testid]="'input-' + ctx.field.name"
          [value]="strVal"
          [readOnly]="ctx.field.readonly"
          (focus)="ctx.onFocus()"
          (blur)="ctx.onBlur()"
          (compositionstart)="ctx.onCompositionStart()"
          (compositionend)="ctx.onCompositionEnd()"
          (input)="onTextInput($event)"
        />
      }
      @if (ctx.field.type === 'decimal' && ctx.field.formatted?.display) {
        <div class="ps-helper" [attr.data-testid]="'display-hint-' + ctx.field.name">Formatted: {{ ctx.field.formatted.display }}</div>
      }
      @if (ctx.conflict; as conf) {
        <div class="ps-conflict" role="alert" [attr.data-testid]="'conflict-' + ctx.field.name">
          <span>Server updated ({{ conf.cause }}) -> "{{ conf.serverValue ?? '' }}"</span>
          <button type="button" (click)="ctx.onAcceptServerConflict()">Accept server</button>
          <button type="button" (click)="ctx.onReapplyDraftConflict()">Reapply mine</button>
        </div>
      }
      @if (ctx.errors.length > 0) {
        <div class="ps-field-errors" role="alert" [attr.data-testid]="'error-' + ctx.field.name">
          @for (err of ctx.errors; track err) {
            <div>{{ err }}</div>
          }
        </div>
      }
    </div>
  `,
})
export class AngularNativeFieldComponent {
  constructor(@Inject(PANEL_FIELD_CONTEXT) public readonly ctx: AngularFieldContext) {}

  get strVal(): string {
    return this.ctx.value === null || this.ctx.value === undefined ? '' : String(this.ctx.value);
  }
  get isMasked(): boolean {
    return Boolean(this.ctx.field.masked && !('raw' in (this.ctx.field.formatted ?? {})));
  }
  get optionEntries(): Array<[string, string]> {
    return Object.entries(this.ctx.field.options ?? {});
  }
  onSelectChange(e: Event): void {
    this.ctx.onChange((e.target as HTMLSelectElement).value);
  }
  onTextInput(e: Event): void {
    this.ctx.onChange((e.target as HTMLInputElement | HTMLTextAreaElement).value);
  }
}

export const angularNativePack = definePanelUI({
  id: '@ftpsofts/panel-suite-components-angular-native',
  PanelShell: AngularNativeShellComponent,
  TableView: AngularNativeTableComponent,
  FormContainer: AngularNativeFormComponent,
  FieldControl: AngularNativeFieldComponent,
});
