import { provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication, type BootstrapContext } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideServerRendering, renderApplication } from '@angular/platform-server';
import { PANEL_INITIAL_ENVELOPE } from '@ftpsofts/panel-suite-ui-angular';
import type { IntentResponse } from '@ftpsofts/panel-suite-ui-core';
import { AppComponent } from './app/app.component.js';

export const bootstrap = (context: BootstrapContext) =>
  bootstrapApplication(
    AppComponent,
    {
      providers: [provideZonelessChangeDetection(), provideNoopAnimations(), provideServerRendering()],
    },
    context,
  );

export async function renderAngularPanelToString(initialEnvelope: IntentResponse): Promise<string> {
  return renderApplication(
    (context) =>
      bootstrapApplication(
        AppComponent,
        {
          providers: [
            provideZonelessChangeDetection(),
            provideNoopAnimations(),
            provideServerRendering(),
            { provide: PANEL_INITIAL_ENVELOPE, useValue: initialEnvelope },
          ],
        },
        context,
      ),
    {
      document: '<!doctype html><html><head><title>SSR</title></head><body><ps-app-root></ps-app-root></body></html>',
    },
  );
}

export default bootstrap;
