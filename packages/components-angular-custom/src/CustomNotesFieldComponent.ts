import { Component, Inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PANEL_FIELD_CONTEXT, type AngularFieldContext } from '@ftpsofts/panel-suite-ui-angular';

@Component({
  selector: 'ps-ng-custom-notes',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="ps-field ps-layer-custom" [attr.data-testid]="'field-wrap-' + ctx.field.name" data-ps-adapter="custom-ng-notes">
      <label [attr.for]="'field-' + ctx.field.name">{{ ctx.field.label }} (Custom Adapter)</label>
      <textarea
        [id]="'field-' + ctx.field.name"
        [attr.data-testid]="'input-' + ctx.field.name"
        [value]="ctx.value == null ? '' : ctx.value + ''"
        [readOnly]="ctx.field.readonly"
        (focus)="ctx.onFocus()"
        (blur)="ctx.onBlur()"
        (compositionstart)="ctx.onCompositionStart()"
        (compositionend)="ctx.onCompositionEnd()"
        (input)="onText($event)"
      ></textarea>
    </div>
  `,
})
export class CustomNotesFieldComponent {
  constructor(@Inject(PANEL_FIELD_CONTEXT) public readonly ctx: AngularFieldContext) {}
  onText(e: Event): void {
    this.ctx.onChange((e.target as HTMLTextAreaElement).value);
  }
}

export default CustomNotesFieldComponent;
