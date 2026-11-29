import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { cx } from './cx';

export interface EmptyStateProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: LucideIcon;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Usually one Button that invites the next step, such as "Connect Gmail". */
  action?: React.ReactNode;
  headingLevel?: 'h2' | 'h3' | 'h4';
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  action,
  headingLevel: Heading = 'h3',
  className,
  ...rest
}) => (
  <div
    className={cx(
      'flex flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-white/10 px-6 py-10 text-center',
      className,
    )}
    {...rest}
  >
    {Icon ? (
      <span
        aria-hidden="true"
        className="mb-1 grid h-10 w-10 place-items-center rounded-lg border border-white/[0.06] bg-white/[0.04] text-gray-300 [&_svg]:h-5 [&_svg]:w-5"
      >
        <Icon />
      </span>
    ) : null}
    <Heading className="text-[15px]/6 font-semibold text-white">{title}</Heading>
    {description ? <p className="max-w-sm text-[13px]/5 text-gray-400">{description}</p> : null}
    {action ? <div className="mt-2">{action}</div> : null}
  </div>
);
