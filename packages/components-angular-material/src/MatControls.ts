import { Component, Inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { PANEL_FIELD_CONTEXT, type AngularFieldContext } from '@ftpsofts/panel-suite-ui-angular';

@Component({
  selector: 'ps-ng-mat-select',
  standalone: true,
  imports: [CommonModule, MatFormFieldModule, MatSelectModule],
  template: `
    <div class="ps-field ps-layer-ng-material" [attr.data-testid]="'field-wrap-' + ctx.field.name" data-ps-adapter="mat-select">
      <mat-form-field appearance="outline" style="width: 100%">
        <mat-label>{{ ctx.field.label }}</mat-label>
        <mat-select
          [id]="'field-' + ctx.field.name"
          [attr.data-testid]="'input-' + ctx.field.name"
          [value]="strVal"
          [disabled]="ctx.field.readonly"
          (focus)="ctx.onFocus()"
          (blur)="ctx.onBlur()"
          (selectionChange)="ctx.onChange($event.value)"
        >
          <mat-option value="">Select...</mat-option>
          @for (entry of optionEntries; track entry[0]) {
            <mat-option [value]="entry[0]">{{ entry[1] }}</mat-option>
          }
        </mat-select>
        @if (ctx.errors.length > 0) {
          <mat-error [attr.data-testid]="'error-' + ctx.field.name">{{ ctx.errors[0] }}</mat-error>
        }
      </mat-form-field>
    </div>
  `,
})
export class MatSelectFieldComponent {
  constructor(@Inject(PANEL_FIELD_CONTEXT) public readonly ctx: AngularFieldContext) {}
  get strVal(): string {
    return this.ctx.value === null || this.ctx.value === undefined ? '' : String(this.ctx.value);
  }
  get optionEntries(): Array<[string, string]> {
    return Object.entries(this.ctx.field.options ?? {});
  }
}

@Component({
  selector: 'ps-ng-mat-decimal',
  standalone: true,
  imports: [CommonModule, MatFormFieldModule, MatInputModule],
  template: `
    <div class="ps-field ps-layer-ng-material" [attr.data-testid]="'field-wrap-' + ctx.field.name" data-ps-adapter="mat-decimal">
      <mat-form-field appearance="outline" style="width: 100%">
        <mat-label>{{ ctx.field.label }}</mat-label>
        <input
          matInput
          type="text"
          [id]="'field-' + ctx.field.name"
          [attr.data-testid]="'input-' + ctx.field.name"
          [value]="strVal"
          [readOnly]="ctx.field.readonly"
          (focus)="ctx.onFocus()"
          (blur)="ctx.onBlur()"
          (compositionstart)="ctx.onCompositionStart()"
          (compositionend)="ctx.onCompositionEnd()"
          (input)="onTextInput($event)"
        />
        @if (ctx.field.formatted?.display) {
          <mat-hint [attr.data-testid]="'display-hint-' + ctx.field.name">Formatted: {{ ctx.field.formatted.display }}</mat-hint>
        }
        @if (ctx.errors.length > 0) {
          <mat-error [attr.data-testid]="'error-' + ctx.field.name">{{ ctx.errors[0] }}</mat-error>
        }
      </mat-form-field>
    </div>
  `,
})
export class MatDecimalFieldComponent {
  constructor(@Inject(PANEL_FIELD_CONTEXT) public readonly ctx: AngularFieldContext) {}
  get strVal(): string {
    return this.ctx.value === null || this.ctx.value === undefined ? '' : String(this.ctx.value);
  }
  onTextInput(e: Event): void {
    this.ctx.onChange((e.target as HTMLInputElement).value);
  }
}
