// Class sets shared by kit components: 8px-radius controls, hairline borders, solid fill only for
// the primary action and Approve.
import { cx } from './cx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'approve';
export type ButtonSize = 'sm' | 'md' | 'lg';

export const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gp-focus';

const VARIANT: Record<ButtonVariant, string> = {
  primary:
    'rounded-lg border-transparent bg-gp-primary text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18)] hover:bg-[#5a9dff]',
  secondary:
    'rounded-lg border-white/10 bg-white/[0.04] text-gray-200 hover:border-white/15 hover:bg-white/[0.08] hover:text-white',
  ghost: 'rounded-lg border-transparent bg-transparent text-gp-primary hover:bg-white/[0.05] hover:text-[#7cb3ff]',
  danger: 'rounded-lg border-gp-block-tint/35 bg-gp-block-tint/10 text-gp-block hover:bg-gp-block-tint/20',
  approve:
    'rounded-lg border-transparent bg-gp-allow-solid text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.15)] hover:bg-gp-allow-solid/90',
};

const SIZE: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-[13px]/normal',
  md: 'h-9 px-4 text-sm/normal',
  lg: 'h-11 px-5 text-[15px]/normal',
};

/** Classes for a Button; also usable on an element that cannot take `asChild`. */
export const buttonClasses = (variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', className?: string) =>
  cx(
    'inline-flex items-center justify-center gap-2 whitespace-nowrap border font-medium',
    'transition-colors duration-gp-base ease-gp-out disabled:cursor-not-allowed disabled:opacity-50',
    'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0',
    focusRing,
    SIZE[size],
    VARIANT[variant],
    className,
  );

export const iconButtonClasses = cx(
  'inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.03] text-gray-300',
  'transition-colors duration-gp-base hover:bg-white/[0.08] hover:text-white [&_svg]:h-4 [&_svg]:w-4',
  focusRing,
);
