import type { Component } from 'svelte';

export type SvelteLazyFieldLoader = () => Promise<{ default: Component<any> }>;

export interface SvelteComponentPack {
  id: string;
  PanelShell: Component<any>;
  TableView: Component<any>;
  FormContainer: Component<any>;
  FieldControl: Component<any>;
  components?: Record<string, Component<any>>;
  lazyComponents?: Record<string, SvelteLazyFieldLoader>;
  allowedDynamicComponents?: string[];
}

export function assertValidSveltePack(pack: Partial<SvelteComponentPack>): asserts pack is SvelteComponentPack {
  const required: Array<keyof SvelteComponentPack> = ['id', 'PanelShell', 'TableView', 'FormContainer', 'FieldControl'];
  for (const key of required) {
    if (!pack[key]) {
      throw new Error(`Missing required Svelte UI component adapter in pack: ${key}`);
    }
  }
}

export function definePanelUI(pack: SvelteComponentPack): SvelteComponentPack {
  assertValidSveltePack(pack);
  return pack;
}

export function composeSveltePack(
  base: SvelteComponentPack,
  overrides: {
    id?: string;
    components?: Record<string, Component<any>>;
    lazyComponents?: Record<string, SvelteLazyFieldLoader>;
    allowedDynamicComponents?: string[];
  },
): SvelteComponentPack {
  return definePanelUI({
    ...base,
    id: overrides.id ?? `${base.id}+mixed`,
    components: { ...(base.components ?? {}), ...(overrides.components ?? {}) },
    lazyComponents: { ...(base.lazyComponents ?? {}), ...(overrides.lazyComponents ?? {}) },
    allowedDynamicComponents: overrides.allowedDynamicComponents ?? base.allowedDynamicComponents,
  });
}
