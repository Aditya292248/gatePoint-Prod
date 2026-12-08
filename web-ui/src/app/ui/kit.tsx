// Building blocks every signed-in page shares, so panels, tabs, status labels, notices and selects
// look and behave the same everywhere. Styles come from ./styles.ts and the .gp-app tokens.
import React, { useRef } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ChevronDown } from 'lucide-react';
import { card, cardHead, cardTitle, cx, fieldControl } from './styles';

// ---------- Status ----------

/**
 * wait: a person has to decide (amber, pending approvals only). done: it went through (green).
 * block: blocked, denied or failed (red). info: in progress (blue). neutral: anything else.
 */
export type StatusTone = 'wait' | 'done' | 'block' | 'info' | 'neutral';

const STATUS_TEXT: Record<StatusTone, string> = {
  wait: 'text-gp-ask',
  done: 'text-gp-allow',
  block: 'text-gp-block',
  info: 'text-gp-link',
  neutral: 'text-gp-fg-2',
};

/** A status as a dot and a label. The label carries the meaning; the color only repeats it. */
export const Status: React.FC<{ tone: StatusTone; children: React.ReactNode; className?: string }> = ({
  tone,
  children,
  className,
}) => (
  <span
    className={cx(
      'inline-flex items-center gap-2 whitespace-nowrap text-sm/normal font-medium',
      STATUS_TEXT[tone],
      className,
    )}
  >
    <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
    {children}
  </span>
);

/** A small count next to a tab or nav item, e.g. pending approvals. */
export const Count: React.FC<{ n: number; tone?: 'wait' | 'neutral'; label?: string; className?: string }> = ({
  n,
  tone = 'neutral',
  label,
  className,
}) => (
  <span
    aria-label={label}
    className={cx(
      'inline-grid min-w-[22px] place-items-center rounded px-1.5 text-[13px]/5 font-semibold tabular-nums',
      tone === 'wait' ? 'bg-gp-ask-tint/[0.16] text-gp-ask' : 'bg-gp-fg-1/[0.08] text-gp-fg-2',
      className,
    )}
  >
    {n}
  </span>
);

// ---------- Panels ----------

/** A solid charcoal panel with an optional title row. */
export const Panel: React.FC<
  Omit<React.HTMLAttributes<HTMLElement>, 'title'> & {
    title?: React.ReactNode;
    /** Right side of the title row: a link or a small button. */
    actions?: React.ReactNode;
    headingId?: string;
    as?: 'section' | 'div' | 'aside';
  }
> = ({ title, actions, headingId, as: Tag = 'section', className, children, ...rest }) => (
  <Tag
    className={cx(card, 'min-w-0 overflow-hidden', className)}
    aria-labelledby={title && headingId ? headingId : undefined}
    {...rest}
  >
    {title ? (
      <div className={cardHead}>
        <h2 id={headingId} className={cardTitle}>
          {title}
        </h2>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
    ) : null}
    {children}
  </Tag>
);

/** One row of a settings-style list inside a Panel: what it is on the left, its controls on the right. */
export const PanelRow: React.FC<{
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}> = ({ title, description, children, className }) => (
  <div
    className={cx(
      'flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-gp-line px-5 py-4 first:border-t-0 max-md:px-4',
      className,
    )}
  >
    <div className="min-w-0 flex-1 basis-64">
      <h3 className="text-base/snug font-semibold text-gp-fg-1">{title}</h3>
      {description ? <div className="mt-1 text-sm/normal text-gp-fg-2">{description}</div> : null}
    </div>
    {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
  </div>
);

// ---------- Tabs ----------

export interface TabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
  /** Colors the count amber: it counts requests waiting for a person. */
  countTone?: 'wait' | 'neutral';
}

/**
 * Underlined view tabs (Pending / History, Recent / Needs approval). A tablist: Tab reaches the
 * selected tab, the arrow keys move between tabs and select them. Each tab controls `panelId`.
 */
export function Tabs<T extends string>({
  label,
  items,
  value,
  onChange,
  panelId,
  className,
}: {
  label: string;
  items: TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  panelId?: string;
  className?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: React.KeyboardEvent) => {
    const index = items.findIndex((item) => item.id === value);
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: items.length - 1 - index }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = items[(index + step + items.length) % items.length];
    onChange(next.id);
    window.requestAnimationFrame(() =>
      list.current?.querySelector<HTMLButtonElement>(`[data-tab="${CSS.escape(next.id)}"]`)?.focus(),
    );
  };
  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cx('flex items-stretch gap-6 overflow-x-auto overflow-y-hidden', className)}
    >
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            data-tab={item.id}
            aria-selected={selected}
            aria-controls={panelId}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.id)}
            className={cx(
              'inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap border-b-2 px-0.5 text-[15px]/normal font-semibold transition-colors',
              selected ? 'border-gp-link text-gp-fg-1' : 'border-transparent text-gp-fg-2 hover:text-gp-fg-1',
            )}
          >
            {item.label}
            {item.count !== undefined ? <Count n={item.count} tone={item.countTone} /> : null}
          </button>
        );
      })}
    </div>
  );
}

// ---------- Notice ----------

/** An actionable notice: what needs doing, why, and the one action that does it. */
export const Notice: React.FC<{
  icon: LucideIcon;
  title: React.ReactNode;
  children?: React.ReactNode;
  action?: React.ReactNode;
  tone?: 'info' | 'warning' | 'error';
  className?: string;
  role?: string;
}> = ({ icon: Icon, title, children, action, tone = 'info', className, role }) => (
  <div
    role={role}
    className={cx(
      'flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border px-5 py-4 max-md:px-4',
      tone === 'info' && 'border-gp-link/30 bg-gp-info-surface',
      tone === 'warning' && 'border-gp-ask-tint/30 bg-gp-ask-surface',
      tone === 'error' && 'border-gp-block-tint/35 bg-gp-block-surface',
      className,
    )}
  >
    <span
      aria-hidden="true"
      className={cx(
        'grid h-9 w-9 shrink-0 place-items-center rounded-md [&_svg]:h-[18px] [&_svg]:w-[18px]',
        tone === 'info' && 'bg-gp-link/15 text-gp-link',
        tone === 'warning' && 'bg-gp-ask-tint/15 text-gp-ask',
        tone === 'error' && 'bg-gp-block-tint/15 text-gp-block',
      )}
    >
      <Icon />
    </span>
    <div className="min-w-0 flex-1 basis-56">
      <p className="text-base/snug font-semibold text-gp-fg-1">{title}</p>
      {children ? <div className="mt-0.5 text-sm/normal text-gp-fg-2">{children}</div> : null}
    </div>
    {action ? <div className="flex shrink-0 flex-wrap gap-2 max-md:w-full max-md:pl-[52px]">{action}</div> : null}
  </div>
);

// ---------- Select ----------

/** A native select in the app's field style, with its own chevron. */
export const Select: React.FC<React.SelectHTMLAttributes<HTMLSelectElement> & { wrapperClassName?: string }> = ({
  className,
  wrapperClassName,
  children,
  ...rest
}) => (
  <span className={cx('relative inline-flex min-w-0', wrapperClassName)}>
    <select className={cx(fieldControl, 'w-full min-w-0 appearance-none pr-9', className)} {...rest}>
      {children}
    </select>
    <ChevronDown
      aria-hidden="true"
      className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gp-fg-2"
    />
  </span>
);

// ---------- Loading and errors ----------

/** A short error for a panel or page that could not load, with a retry when there is one. */
export const LoadError: React.FC<{ what: string; error: Error; onRetry?: () => void; className?: string }> = ({
  what,
  error,
  onRetry,
  className,
}) => (
  <div role="alert" className={cx('flex flex-wrap items-center gap-3 px-5 py-4 text-sm/normal', className)}>
    <p className="min-w-0 flex-1 text-gp-block">
      Couldn&apos;t load {what}: {error.message}
    </p>
    {onRetry ? (
      <button
        type="button"
        onClick={onRetry}
        className="rounded-sm font-semibold text-gp-link underline-offset-4 hover:underline"
      >
        Try again
      </button>
    ) : null}
  </div>
);
