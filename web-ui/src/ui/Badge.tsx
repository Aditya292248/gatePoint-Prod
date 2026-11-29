import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { cx } from './cx';
import { DECISION_DOT, DECISION_TONE, type Decision } from './decision';

export type BadgeTone = Decision | 'info' | 'neutral';

const TONE: Record<BadgeTone, string> = {
  ...DECISION_TONE,
  info: 'border-gp-highlight/30 bg-gp-highlight/10 text-gp-highlight',
  neutral: 'border-white/10 bg-white/[0.04] text-gray-300',
};

const DOT: Record<BadgeTone, string> = { ...DECISION_DOT, info: 'bg-gp-highlight', neutral: 'bg-gray-400' };

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  /** A leading status dot. Ignored when `icon` is set. */
  dot?: boolean;
  icon?: LucideIcon;
}

/** Status pill. Color is never the only signal, so keep a text label inside. */
export const Badge: React.FC<BadgeProps> = ({
  tone = 'neutral',
  dot = false,
  icon: Icon,
  className,
  children,
  ...rest
}) => (
  <span
    className={cx(
      'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs/5 font-medium',
      '[&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:shrink-0',
      TONE[tone],
      className,
    )}
    {...rest}
  >
    {Icon ? (
      <Icon aria-hidden="true" />
    ) : dot ? (
      <span aria-hidden="true" className={cx('h-2 w-2 shrink-0 rounded-full', DOT[tone])} />
    ) : null}
    {children}
  </span>
);
