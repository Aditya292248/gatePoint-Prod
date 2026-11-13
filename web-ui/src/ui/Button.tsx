import React, { forwardRef } from 'react';
import { Slot, Slottable } from '@radix-ui/react-slot';
import { Loader2 } from 'lucide-react';
import { buttonClasses, type ButtonSize, type ButtonVariant } from './styles';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Render the single child (for example a router Link) with button styling instead of a <button>. */
  asChild?: boolean;
  /** Shows a spinner, sets aria-busy and ignores clicks. */
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant, size, asChild = false, loading = false, disabled, className, type, children, onClick, ...rest }, ref) => {
    const Comp = asChild ? Slot : 'button';
    const blocked = Boolean(disabled || loading);
    const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
      // A disabled <button> gets no clicks; an asChild link has to be stopped by hand.
      if (blocked) {
        event.preventDefault();
        return;
      }
      onClick?.(event);
    };
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : (type ?? 'button')}
        className={buttonClasses(variant, size, className)}
        disabled={asChild ? undefined : blocked}
        aria-disabled={asChild && blocked ? true : undefined}
        aria-busy={loading || undefined}
        onClick={handleClick}
        {...rest}
      >
        {loading ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
        <Slottable>{children}</Slottable>
      </Comp>
    );
  },
);
Button.displayName = 'Button';
