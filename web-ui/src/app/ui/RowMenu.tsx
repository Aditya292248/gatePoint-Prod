// A row's ⋯ menu: a few actions on one item (an account, a token). Opens on click, focuses its first
// item, and closes on Escape (focus back to the button), a click outside, or a chosen item.
import React, { useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { cx, iconButton, popShadow } from './styles';

export interface RowMenuItem {
  label: string;
  onSelect: () => void;
  /** A link instead of a button: a full navigation, such as a provider's sign-in. */
  href?: string;
  tone?: 'danger';
}

const RowMenu: React.FC<{ label: string; items: RowMenuItem[] }> = ({ label, items }) => {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    wrap.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  if (!items.length) return null;
  const itemClass = (item: RowMenuItem) =>
    cx(
      'flex min-h-[38px] w-full items-center rounded px-3 text-left text-sm/normal transition hover:bg-gp-fg-1/[0.07]',
      item.tone === 'danger' ? 'text-gp-block' : 'text-gray-100 hover:text-gp-fg-1',
    );
  return (
    <div ref={wrap} className="relative">
      <button
        ref={toggle}
        type="button"
        className={iconButton}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={label}
          className={cx(
            'absolute right-0 top-10 z-10 w-48 overflow-hidden rounded-md border border-gp-fg-1/[0.12] bg-gp-raised p-1',
            popShadow,
          )}
        >
          {items.map((item) =>
            item.href ? (
              <a key={item.label} role="menuitem" href={item.href} className={itemClass(item)} onClick={item.onSelect}>
                {item.label}
              </a>
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                className={itemClass(item)}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
};

export default RowMenu;
