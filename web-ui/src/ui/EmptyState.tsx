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

/**
 * What a list or panel shows when it has nothing in it. It sits directly in its panel: no box of its
 * own, so a panel never holds a card inside a card.
 */
export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  action,
  headingLevel: Heading = 'h3',
  className,
  ...rest
}) => (
  <div className={cx('flex flex-col items-center justify-center gap-2 px-6 py-10 text-center', className)} {...rest}>
    {Icon ? (
      <span
        aria-hidden="true"
        className="mb-1 grid h-10 w-10 place-items-center rounded-md bg-gp-fg-1/[0.06] text-gp-fg-2 [&_svg]:h-5 [&_svg]:w-5"
      >
        <Icon />
      </span>
    ) : null}
    <Heading className="text-base/6 font-semibold text-gp-fg-1">{title}</Heading>
    {description ? <p className="max-w-md text-[15px]/6 text-gp-fg-2">{description}</p> : null}
    {action ? <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div> : null}
  </div>
);
