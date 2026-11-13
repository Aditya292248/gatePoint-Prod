import React from 'react';
import { cx } from './cx';

/** A keyboard key, for shortcut hints such as <Kbd>Space</Kbd>. */
export const Kbd: React.FC<React.HTMLAttributes<HTMLElement>> = ({ className, ...rest }) => (
  <kbd
    className={cx(
      'inline-flex min-w-[1.5rem] items-center justify-center rounded-md border border-gp-muted/60 bg-gp-background',
      'px-1.5 py-px font-mono text-[11px]/4 text-gray-400',
      className,
    )}
    {...rest}
  />
);
