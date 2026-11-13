import React from 'react';
import { cx } from './cx';

type DivProps = React.HTMLAttributes<HTMLDivElement>;

export interface CardProps extends DivProps {
  /** Pads the card itself, for simple cards that skip CardHeader / CardBody. */
  padded?: boolean;
  /** Blue border and gp-glow, for the one card on a page that needs attention. */
  glow?: boolean;
}

/** Dashboard card: #0e0e0e at 90% with a gp-muted border. */
export const Card: React.FC<CardProps> = ({ padded = false, glow = false, className, ...rest }) => (
  <div
    className={cx(
      'rounded-2xl border bg-gp-card/90',
      glow ? 'border-gp-primary/25 shadow-gp-glow' : 'border-gp-muted/60',
      padded && 'p-6 max-[640px]:p-5',
      className,
    )}
    {...rest}
  />
);

export const CardHeader: React.FC<DivProps> = ({ className, ...rest }) => (
  <div
    className={cx('flex items-start justify-between gap-3 px-6 pb-2 pt-6 max-[640px]:px-5 max-[640px]:pt-5', className)}
    {...rest}
  />
);

export const CardTitle: React.FC<React.HTMLAttributes<HTMLHeadingElement> & { as?: 'h2' | 'h3' | 'h4' }> = ({
  as: Heading = 'h2',
  className,
  ...rest
}) => <Heading className={cx('text-lg/tight font-semibold text-white', className)} {...rest} />;

export const CardDescription: React.FC<React.HTMLAttributes<HTMLParagraphElement>> = ({ className, ...rest }) => (
  <p className={cx('mt-1 text-sm/normal text-gray-400', className)} {...rest} />
);

export const CardBody: React.FC<DivProps> = ({ className, ...rest }) => (
  <div className={cx('px-6 pb-6 pt-2 max-[640px]:px-5 max-[640px]:pb-5', className)} {...rest} />
);

export const CardFooter: React.FC<DivProps> = ({ className, ...rest }) => (
  <div
    className={cx(
      'flex items-center justify-end gap-2 border-t border-gp-muted/60 px-6 py-4 max-[640px]:px-5',
      className,
    )}
    {...rest}
  />
);
