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
      'flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-gp-muted/60 px-6 py-12 text-center',
      className,
    )}
    {...rest}
  >
    {Icon ? (
      <span
        aria-hidden="true"
        className="grid h-12 w-12 place-items-center rounded-xl border border-gp-muted/60 bg-gp-background text-gp-primary [&_svg]:h-6 [&_svg]:w-6"
      >
        <Icon />
      </span>
    ) : null}
    <Heading className="text-base/normal font-semibold text-white">{title}</Heading>
    {description ? <p className="max-w-sm text-sm/normal text-gray-400">{description}</p> : null}
    {action ? <div className="mt-2">{action}</div> : null}
  </div>
);
