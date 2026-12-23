import { CSP_NONCE, provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { AppComponent } from './app/app.component.js';

const cspNonce =
  typeof document !== 'undefined'
    ? document.querySelector('meta[name="csp-nonce"]')?.getAttribute('content') ?? ''
    : '';

bootstrapApplication(AppComponent, {
  providers: [
    provideZonelessChangeDetection(),
    provideNoopAnimations(),
    ...(cspNonce && !cspNonce.startsWith('__PS_') ? [{ provide: CSP_NONCE, useValue: cspNonce }] : []),
  ],
}).catch((err) => console.error(err));
