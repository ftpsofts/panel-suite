import { Suspense, lazy, useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { FieldComponentOverride, FieldControlProps, LazyFieldLoader, UiComponentPack } from './pack.js';

const lazyCache = new Map<string, React.LazyExoticComponent<FieldComponentOverride>>();

export function DynamicFieldResolver({
  pack,
  props,
}: {
  pack: UiComponentPack;
  props: FieldControlProps;
}) {
  const compKey = props.field.component;
  if (!compKey) {
    const DefaultField = pack.FieldControl;
    return <DefaultField {...props} />;
  }

  const eager = pack.components?.[compKey];
  if (eager) {
    const Comp = eager;
    return <Comp {...props} />;
  }

  const allowed = pack.allowedDynamicComponents ?? [];
  const loader: LazyFieldLoader | undefined = pack.lazyComponents?.[compKey];
  if (allowed.includes(compKey) && loader) {
    let LazyComp = lazyCache.get(compKey);
    if (!LazyComp) {
      LazyComp = lazy(loader);
      lazyCache.set(compKey, LazyComp);
    }
    return (
      <Suspense fallback={<div className="ps-helper">Loading component {compKey}...</div>}>
        <LazyComp {...props} />
      </Suspense>
    );
  }

  throw new Error(`Unregistered or disallowed dynamic component adapter: ${compKey}`);
}

export interface AccessibleModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Portal + Focus-Trap Modal coordinating z-index layers (--ps-z-modal) and keyboard accessibility (WCAG 2.2 AA).
 */
export function AccessibleModal({ open, title, onClose, children }: AccessibleModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    const focusables = dialog?.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    focusables?.[0]?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && focusables && focusables.length > 0) {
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

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      className="ps-portal-backdrop"
      style={{ zIndex: 'var(--ps-z-modal, 1300)' as unknown as number }}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="ps-portal-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="accessible-modal"
      >
        <div className="ps-portal-header">
          <h3>{title}</h3>
          <button type="button" data-testid="modal-close" aria-label="Close modal" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="ps-portal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
