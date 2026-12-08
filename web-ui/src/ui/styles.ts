// Class sets shared by kit components: 6px-radius controls, hairline borders, a solid blue fill only
// for the primary action (Approve included), and 44px touch targets below the md breakpoint.
import { cx } from './cx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'approve';
export type ButtonSize = 'sm' | 'md' | 'lg';

export const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gp-focus';

const primary = 'border-transparent bg-gp-primary text-gp-on-primary hover:bg-gp-primary-hover';

const VARIANT: Record<ButtonVariant, string> = {
  primary,
  secondary:
    'border-gp-fg-1/[0.14] bg-gp-fg-1/[0.05] text-gray-100 hover:border-gp-fg-1/20 hover:bg-gp-fg-1/[0.09] hover:text-gp-fg-1',
  ghost: 'border-transparent bg-transparent text-gp-link hover:bg-gp-fg-1/[0.06]',
  danger: 'border-gp-block-tint/45 bg-transparent text-gp-block hover:bg-gp-block-tint/10',
  // Approving is the primary decision: the same blue as every other primary action.
  approve: primary,
};

const SIZE: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-sm/normal max-md:min-h-[44px]',
  md: 'h-10 px-4 text-[15px]/normal max-md:min-h-[44px]',
  lg: 'h-11 px-5 text-base/normal',
};

/** Classes for a Button; also usable on an element that cannot take `asChild`. */
export const buttonClasses = (variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', className?: string) =>
  cx(
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md border font-semibold',
    'transition-colors duration-gp-base ease-gp-out disabled:cursor-not-allowed disabled:opacity-50',
    'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0',
    focusRing,
    SIZE[size],
    VARIANT[variant],
    className,
  );

export const iconButtonClasses = cx(
  'inline-grid h-9 w-9 shrink-0 place-items-center rounded-md border border-transparent bg-transparent text-gp-fg-2',
  'transition-colors duration-gp-base hover:bg-gp-fg-1/[0.07] hover:text-gp-fg-1 max-md:h-11 max-md:w-11 [&_svg]:h-[18px] [&_svg]:w-[18px]',
  focusRing,
);
