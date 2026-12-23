import { defineComponent, h } from 'vue';

export const VUE_REKA_UNUSED_SENTINEL = '__PS_UNUSED_VUE_REKA_SENTINEL__';

export const RekaUnusedExtraWidget = defineComponent({
  name: 'RekaUnusedExtraWidget',
  setup() {
    return () => h('div', { 'data-unused': VUE_REKA_UNUSED_SENTINEL }, VUE_REKA_UNUSED_SENTINEL);
  },
});
