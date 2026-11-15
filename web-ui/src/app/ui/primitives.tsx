import React from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Decision, IconName } from '../data/types';
import { DECISION_META, DECISIONS } from './decisions';
import { ICONS } from './icons';
import { cx, pillBase, pillNeutral, tone, toneDot } from './styles';

export const Dot: React.FC<{ decision?: Decision; className?: string }> = ({ decision, className }) => (
  <span
    aria-hidden="true"
    className={cx('inline-block h-2 w-2 shrink-0 rounded-full', decision ? toneDot[decision] : 'bg-current', className)}
  />
);

type PillProps = {
  decision?: Decision;
  className?: string;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLSpanElement>;

export const Pill: React.FC<PillProps> = ({ decision, className, children, ...rest }) => (
  <span className={cx(pillBase, decision ? tone[decision] : pillNeutral, className)} {...rest}>
    {children}
  </span>
);

/** Square icon chip used for tools and agents: #070707 well, blue icon. */
export const Tile: React.FC<{
  icon: IconName | LucideIcon;
  size?: 'sm' | 'md';
  className?: string;
}> = ({ icon, size = 'sm', className }) => {
  const Icon = typeof icon === 'string' ? ICONS[icon] : icon;
  return (
    <span
      aria-hidden="true"
      className={cx(
        'grid shrink-0 place-items-center border border-gp-muted/60 bg-[#070707] text-gp-primary',
        size === 'sm'
          ? 'h-9 w-9 rounded-lg [&_svg]:h-[18px] [&_svg]:w-[18px]'
          : 'h-12 w-12 rounded-xl [&_svg]:h-6 [&_svg]:w-6',
        className,
      )}
    >
      <Icon />
    </span>
  );
};

/** Stacked allow / ask / block bar. */
export const Meter: React.FC<{
  allow: number;
  ask: number;
  block: number;
  label?: string;
}> = ({ allow, ask, block, label }) => {
  const total = allow + ask + block || 1;
  const width = (n: number) => `${((n / total) * 100).toFixed(1)}%`;
  return (
    <div
      className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-gp-muted"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {allow ? <span className="block h-full bg-gp-allow-dot" style={{ width: width(allow) }} /> : null}
      {ask ? <span className="block h-full bg-gp-ask-dot" style={{ width: width(ask) }} /> : null}
      {block ? <span className="block h-full bg-gp-block-dot" style={{ width: width(block) }} /> : null}
    </div>
  );
};

/** Allow / Ask me / Block segmented control. */
export const DecisionToggle: React.FC<{
  value: Decision;
  onChange: (value: Decision) => void;
  large?: boolean;
  disabled?: boolean;
}> = ({ value, onChange, large, disabled }) => (
  <div
    role="group"
    aria-label="Decision"
    className="inline-flex gap-1 rounded-xl border border-gp-muted/60 bg-[#070707] p-1"
  >
    {DECISIONS.map((d) => {
      const { label, icon: Icon } = DECISION_META[d];
      const pressed = d === value;
      return (
        <button
          key={d}
          type="button"
          aria-pressed={pressed}
          disabled={disabled}
          onClick={() => onChange(d)}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-lg border font-semibold transition-all duration-150 disabled:cursor-not-allowed [&_svg]:h-3.5 [&_svg]:w-3.5',
            large ? 'h-[38px] px-4 text-sm/normal' : 'h-[30px] px-3 text-xs/normal',
            pressed ? tone[d] : 'border-transparent bg-transparent text-gray-400 enabled:hover:text-white',
            disabled && !pressed && 'opacity-50',
          )}
        >
          <Icon />
          {label}
        </button>
      );
    })}
  </div>
);

export const Switch: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}> = ({ checked, onChange, label, disabled }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={cx(
      'relative h-[22px] w-10 shrink-0 cursor-pointer rounded-full border p-0 transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50',
      checked ? 'border-transparent bg-gp-primary' : 'border-gp-muted/60 bg-[#2e2e2e]',
    )}
  >
    <span
      aria-hidden="true"
      className={cx(
        'absolute left-0.5 top-0.5 h-4 w-4 rounded-full transition-transform duration-150',
        checked ? 'translate-x-[18px] bg-white' : 'bg-gray-300',
      )}
    />
  </button>
);
