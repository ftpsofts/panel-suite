declare module 'virtual:panel-suite-registry' {
  export const PANEL_ID: string;
  export const SCHEMA_DEFINITION_VERSION: string;
  export const CSS_LAYERS: string[];
  export const ALLOWED_DYNAMIC_COMPONENTS: string[];
  export const staticComponentRegistry: Record<string, unknown>;
  export const lazyComponentRegistry: Record<string, () => Promise<{ default: unknown }>>;
}
