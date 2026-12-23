import { defineComponent, h } from 'vue';

export const VUE_PRIMEVUE_UNUSED_SENTINEL = '__PS_UNUSED_VUE_PRIMEVUE_SENTINEL__';

export const PrimeVueUnusedExtraWidget = defineComponent({
  name: 'PrimeVueUnusedExtraWidget',
  setup() {
    return () => h('div', { 'data-unused': VUE_PRIMEVUE_UNUSED_SENTINEL }, VUE_PRIMEVUE_UNUSED_SENTINEL);
  },
});
