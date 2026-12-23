import {
  Teleport,
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
  type Component,
  type PropType,
} from 'vue';
import type { VueComponentPack, VueFieldControlProps } from './pack.js';

export const DynamicFieldResolver = defineComponent({
  name: 'DynamicFieldResolver',
  props: {
    pack: { type: Object as PropType<VueComponentPack>, required: true },
    fieldProps: { type: Object as PropType<VueFieldControlProps>, required: true },
  },
  setup(props) {
    const lazyComp = shallowRef<Component | null>(null);
    const lazyError = ref<string | null>(null);

    watch(
      () => props.fieldProps.field.component,
      (compKey) => {
        lazyComp.value = null;
        lazyError.value = null;
        if (!compKey || props.pack.components?.[compKey]) return;
        const allowed = props.pack.allowedDynamicComponents ?? [];
        const loader = props.pack.lazyComponents?.[compKey];
        if (allowed.includes(compKey) && loader) {
          void loader()
            .then((m) => {
              lazyComp.value = (m as { default?: Component }).default ?? (m as unknown as Component);
            })
            .catch((err) => {
              lazyError.value = String(err);
            });
        }
      },
      { immediate: true },
    );

    return () => {
      const compKey = props.fieldProps.field.component;
      if (!compKey) {
        return h(props.pack.FieldControl, props.fieldProps);
      }
      const eager = props.pack.components?.[compKey];
      if (eager) {
        return h(eager, props.fieldProps as unknown as Record<string, unknown>);
      }
      const allowed = props.pack.allowedDynamicComponents ?? [];
      const loader = props.pack.lazyComponents?.[compKey];
      if (allowed.includes(compKey) && loader) {
        if (lazyError.value) {
          return h('div', { class: 'ps-field-errors', role: 'alert' }, lazyError.value);
        }
        if (lazyComp.value) {
          return h(lazyComp.value, props.fieldProps as unknown as Record<string, unknown>);
        }
        return h('div', { class: 'ps-helper' }, `Loading component ${compKey}...`);
      }
      throw new Error(`Unregistered or disallowed Vue dynamic component adapter: ${compKey}`);
    };
  },
});

/**
 * Stacked Teleport Modal + Focus Trap (WCAG 2.2 AA) with Escape / Shift+Tab / Tab cycling & z-index stacking.
 */
export const AccessibleModal = defineComponent({
  name: 'AccessibleModal',
  props: {
    open: { type: Boolean, required: true },
    title: { type: String, required: true },
    stackLevel: { type: Number, default: 0 },
    onClose: { type: Function as PropType<() => void>, required: true },
  },
  setup(props, { slots }) {
    const dialogRef = ref<HTMLElement | null>(null);
    let prevFocus: HTMLElement | null = null;

    const getFocusables = (): HTMLElement[] => {
      if (!dialogRef.value) return [];
      return Array.from(
        dialogRef.value.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!props.open) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        props.onClose();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getFocusables();
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    watch(
      () => props.open,
      async (isOpen) => {
        if (typeof document === 'undefined') return;
        if (isOpen) {
          prevFocus = document.activeElement as HTMLElement | null;
          document.addEventListener('keydown', onKeyDown);
          await nextTick();
          getFocusables()[0]?.focus();
        } else {
          document.removeEventListener('keydown', onKeyDown);
          prevFocus?.focus?.();
        }
      },
      { immediate: true },
    );

    onBeforeUnmount(() => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('keydown', onKeyDown);
      }
    });

    return () => {
      if (!props.open) return null;
      const zIdx = 1300 + props.stackLevel * 10;
      const dialog = h(
        'div',
        {
          class: 'ps-portal-backdrop',
          style: { zIndex: `var(--ps-z-modal-${props.stackLevel}, ${zIdx})` },
          onClick: (e: MouseEvent) => {
            if (e.target === e.currentTarget) props.onClose();
          },
        },
        [
          h(
            'div',
            {
              ref: dialogRef,
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': props.title,
              class: 'ps-modal-dialog',
              'data-testid': props.stackLevel > 0 ? `a11y-modal-stack-${props.stackLevel}` : 'a11y-modal',
              tabindex: -1,
            },
            [
              h('div', { class: 'ps-modal-header' }, [
                h('h2', null, props.title),
                h(
                  'button',
                  {
                    type: 'button',
                    'aria-label': 'Close modal',
                    'data-testid': props.stackLevel > 0 ? `modal-close-${props.stackLevel}` : 'modal-close',
                    onClick: () => props.onClose(),
                  },
                  'Close',
                ),
              ]),
              h('div', { class: 'ps-modal-body' }, slots.default?.()),
            ],
          ),
        ],
      );
      if (typeof document === 'undefined') {
        return dialog;
      }
      return h(Teleport, { to: 'body' }, [dialog]);
    };
  },
});
