<script lang="ts">
  import { tick } from 'svelte';
  import type { Snippet } from 'svelte';

  interface Props {
    open: boolean;
    title: string;
    stackLevel?: number;
    onClose: () => void;
    children?: Snippet;
  }

  let { open, title, stackLevel = 0, onClose, children }: Props = $props();
  let dialogEl = $state<HTMLDivElement | null>(null);
  let prevFocus: HTMLElement | null = null;

  function getFocusables(): HTMLElement[] {
    if (!dialogEl) return [];
    return Array.from(
      dialogEl.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      ),
    );
  }

  function handleKeydown(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'Tab') {
      const list = getFocusables();
      if (list.length === 0) return;
      const first = list[0]!;
      const last = list[list.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  $effect(() => {
    if (typeof document === 'undefined') return;
    if (open) {
      prevFocus = document.activeElement as HTMLElement | null;
      document.addEventListener('keydown', handleKeydown);
      void tick().then(() => getFocusables()[0]?.focus());
      return () => {
        document.removeEventListener('keydown', handleKeydown);
      };
    } else {
      document.removeEventListener('keydown', handleKeydown);
      prevFocus?.focus?.();
    }
  });
</script>

{#if open}
  <div
    class="ps-portal-backdrop"
    style="z-index: var(--ps-z-modal-{stackLevel}, {1300 + stackLevel * 10})"
    role="presentation"
    onclick={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}
  >
    <div
      bind:this={dialogEl}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      class="ps-modal-dialog"
      data-testid={stackLevel > 0 ? `a11y-modal-stack-${stackLevel}` : 'a11y-modal'}
      tabindex="-1"
    >
      <div class="ps-modal-header">
        <h2>{title}</h2>
        <button
          type="button"
          aria-label="Close modal"
          data-testid={stackLevel > 0 ? `modal-close-${stackLevel}` : 'modal-close'}
          onclick={onClose}
        >
          Close
        </button>
      </div>
      <div class="ps-modal-body">
        {@render children?.()}
      </div>
    </div>
  </div>
{/if}
