declare module 'virtual:panel-suite-registry' {
  import type { FieldComponentOverride, LazyFieldLoader } from '@ftpsofts/panel-suite-ui-react';
  export const PANEL_ID: string;
  export const SCHEMA_DEFINITION_VERSION: string;
  export const CSS_LAYERS: readonly string[];
  export const ALLOWED_DYNAMIC_COMPONENTS: readonly string[];
  export const staticComponentRegistry: Record<string, FieldComponentOverride>;
  export const lazyComponentRegistry: Record<string, LazyFieldLoader>;
}
