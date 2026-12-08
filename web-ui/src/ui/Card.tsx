import React from 'react';
import { cx } from './cx';

type DivProps = React.HTMLAttributes<HTMLDivElement>;

export interface CardProps extends DivProps {
  /** Pads the card itself, for simple cards that skip CardHeader / CardBody. */
  padded?: boolean;
  /** Blue border and gp-glow, for the one card on a page that needs attention. */
  glow?: boolean;
}

/** Dashboard card: a gp-card surface with a hairline border. */
export const Card: React.FC<CardProps> = ({ padded = false, glow = false, className, ...rest }) => (
  <div
    className={cx(
      'rounded-lg border bg-gp-card',
      glow ? 'border-gp-link/40 shadow-gp-glow' : 'border-gp-line',
      padded && 'p-5 max-md:p-4',
      className,
    )}
    {...rest}
  />
);

export const CardHeader: React.FC<DivProps> = ({ className, ...rest }) => (
  <div className={cx('flex items-start justify-between gap-3 px-5 pb-1 pt-4 max-md:px-4', className)} {...rest} />
);

export const CardTitle: React.FC<React.HTMLAttributes<HTMLHeadingElement> & { as?: 'h2' | 'h3' | 'h4' }> = ({
  as: Heading = 'h2',
  className,
  ...rest
}) => <Heading className={cx('text-lg/tight font-semibold text-gp-fg-1', className)} {...rest} />;

export const CardDescription: React.FC<React.HTMLAttributes<HTMLParagraphElement>> = ({ className, ...rest }) => (
  <p className={cx('mt-1 text-sm/normal text-gp-fg-2', className)} {...rest} />
);

export const CardBody: React.FC<DivProps> = ({ className, ...rest }) => (
  <div className={cx('px-5 pb-5 pt-2 max-md:px-4 max-md:pb-4', className)} {...rest} />
);

export const CardFooter: React.FC<DivProps> = ({ className, ...rest }) => (
  <div
    className={cx('flex items-center justify-end gap-2 border-t border-gp-line px-5 py-3.5 max-md:px-4', className)}
    {...rest}
  />
);
