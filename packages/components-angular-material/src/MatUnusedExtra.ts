import { Component } from '@angular/core';

export const NG_MAT_UNUSED_SENTINEL = '__PS_UNUSED_NG_MAT_SENTINEL__';

@Component({
  selector: 'ps-ng-mat-unused-extra',
  standalone: true,
  template: `<div [attr.data-unused]="sentinel">{{ sentinel }}</div>`,
})
export class MatUnusedExtraComponent {
  readonly sentinel = NG_MAT_UNUSED_SENTINEL;
}
