// Class sets shared by kit components. Values copy the dashboard on main.
import { cx } from './cx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'approve';
export type ButtonSize = 'sm' | 'md' | 'lg';

export const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gp-focus';

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'rounded-xl border-transparent bg-gp-primary text-white hover:bg-gp-primary/80',
  secondary: 'rounded-lg border-gp-muted/60 bg-transparent text-gray-300 hover:border-gp-primary/50 hover:text-white',
  ghost: 'rounded-lg border-transparent bg-transparent text-gp-primary hover:text-gp-highlight',
  danger: 'rounded-lg border-transparent bg-gp-block-solid text-white hover:bg-gp-block-solid/85',
  approve: 'rounded-lg border-transparent bg-gp-allow-solid text-white hover:bg-gp-allow-solid/85',
};

const SIZE: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs/normal',
  md: 'h-[38px] px-4 text-sm/normal',
  lg: 'h-12 px-5 text-base/normal',
};

/** Classes for a Button; also usable on an element that cannot take `asChild`. */
export const buttonClasses = (variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', className?: string) =>
  cx(
    'inline-flex items-center justify-center gap-2 whitespace-nowrap border font-semibold',
    'transition-colors duration-gp-base ease-gp-out disabled:cursor-not-allowed disabled:opacity-50',
    'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0',
    focusRing,
    SIZE[size],
    VARIANT[variant],
    className,
  );

export const iconButtonClasses = cx(
  'inline-grid h-9 w-9 shrink-0 place-items-center rounded-full border border-gp-muted/60 bg-transparent text-gray-300',
  'transition-colors duration-gp-base hover:border-gp-primary/50 hover:text-white [&_svg]:h-4 [&_svg]:w-4',
  focusRing,
);
