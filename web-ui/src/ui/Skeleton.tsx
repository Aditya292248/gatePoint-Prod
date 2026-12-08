import React from 'react';
import { cx } from './cx';

/**
 * Placeholder block while content loads. Size it with className (for example "h-4 w-40").
 * It is hidden from assistive tech, so mark the loading region with aria-busy instead.
 * The pulse is off under prefers-reduced-motion.
 */
export const Skeleton: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({ className, ...rest }) => (
  <div
    aria-hidden="true"
    className={cx('rounded-md bg-gp-fg-1/[0.06] motion-safe:animate-pulse', className)}
    {...rest}
  />
);
