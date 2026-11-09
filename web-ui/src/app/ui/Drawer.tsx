import React, { useEffect, useRef } from 'react';
import { cx, popShadow } from './styles';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Right-hand sheet with a dimmed backdrop. Escape and the backdrop close it. */
const Drawer: React.FC<{
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  children: React.ReactNode;
}> = ({ open, onClose, labelledBy, children }) => {
  const panel = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    returnFocus.current = document.activeElement as HTMLElement | null;
    const focusTimer = window.setTimeout(() => {
      const target =
        panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current?.querySelector('button');
      target?.focus();
    }, 60);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      // Keep Tab and Shift+Tab inside the panel while it is open.
      if (event.key !== 'Tab' || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => el.getClientRects().length > 0,
      );
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && panel.current.contains(active);
      if (event.shiftKey && (!inside || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKey);
      returnFocus.current?.focus?.();
    };
  }, [open, onClose]);

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className={cx(
          'fixed inset-0 z-[60] bg-black/70 transition-opacity duration-200',
          open ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      />
      <aside
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-hidden={!open}
        className={cx(
          'fixed bottom-0 right-0 top-0 z-[61] flex w-[min(480px,100vw)] flex-col border-l border-gp-muted/60 bg-gp-background transition-[transform,visibility] duration-200',
          popShadow,
          open ? 'visible translate-x-0' : 'invisible translate-x-full',
        )}
      >
        {children}
      </aside>
    </>
  );
};

export default Drawer;
