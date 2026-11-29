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
      'rounded-xl border bg-gp-card shadow-[inset_0_1px_0_0_rgba(255,255,255,0.03),0_1px_2px_0_rgba(0,0,0,0.3)]',
      glow ? 'border-gp-primary/30 shadow-gp-glow' : 'border-white/[0.06]',
      padded && 'p-5 max-[640px]:p-4',
      className,
    )}
    {...rest}
  />
);

export const CardHeader: React.FC<DivProps> = ({ className, ...rest }) => (
  <div className={cx('flex items-start justify-between gap-3 px-5 pb-1 pt-4 max-[640px]:px-4', className)} {...rest} />
);

export const CardTitle: React.FC<React.HTMLAttributes<HTMLHeadingElement> & { as?: 'h2' | 'h3' | 'h4' }> = ({
  as: Heading = 'h2',
  className,
  ...rest
}) => <Heading className={cx('text-[15px]/6 font-semibold text-white', className)} {...rest} />;

export const CardDescription: React.FC<React.HTMLAttributes<HTMLParagraphElement>> = ({ className, ...rest }) => (
  <p className={cx('mt-0.5 text-[13px]/normal text-gray-400', className)} {...rest} />
);

export const CardBody: React.FC<DivProps> = ({ className, ...rest }) => (
  <div className={cx('px-5 pb-5 pt-2 max-[640px]:px-4 max-[640px]:pb-4', className)} {...rest} />
);

export const CardFooter: React.FC<DivProps> = ({ className, ...rest }) => (
  <div
    className={cx(
      'flex items-center justify-end gap-2 border-t border-white/[0.06] px-5 py-3.5 max-[640px]:px-4',
      className,
    )}
    {...rest}
  />
);
