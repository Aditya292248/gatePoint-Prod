// Shared frame for Dialog and Drawer: Radix Dialog for focus trap, Escape, scroll lock and
// focus return; framer-motion for the enter and exit animation.
import React, { useCallback, useRef, useState } from 'react';
import * as RadixDialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { cx } from './cx';
import { useMotionPreset } from './motion';
import { iconButtonClasses } from './styles';

export interface ModalProps {
  /** Controlled open state. Leave unset (and use `trigger` or `defaultOpen`) for an uncontrolled modal. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** An element that opens the modal, for example a Button. Focus returns to it on close. */
  trigger?: React.ReactElement;
  /** Required: names the modal for screen readers. */
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  /** Actions, usually Buttons; wrap a cancel button in DialogClose to close on click. */
  footer?: React.ReactNode;
  /** Label for the corner close button. */
  closeLabel?: string;
  className?: string;
}

const useControllableOpen = (
  open: boolean | undefined,
  defaultOpen: boolean,
  onOpenChange: ((open: boolean) => void) | undefined,
) => {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen);
  const controlled = open !== undefined;
  const setOpen = useCallback(
    (next: boolean) => {
      if (!controlled) setUncontrolled(next);
      onOpenChange?.(next);
    },
    [controlled, onOpenChange],
  );
  return [controlled ? open : uncontrolled, setOpen] as const;
};

export const Modal: React.FC<ModalProps & { variant: 'dialog' | 'drawer' }> = ({
  variant,
  open,
  defaultOpen = false,
  onOpenChange,
  trigger,
  title,
  description,
  children,
  footer,
  closeLabel = 'Close',
  className,
}) => {
  const [isOpen, setOpen] = useControllableOpen(open, defaultOpen, onOpenChange);
  const overlayMotion = useMotionPreset('fade');
  const panelMotion = useMotionPreset(variant === 'drawer' ? 'slideRight' : 'pop');
  const drawer = variant === 'drawer';
  // Radix returns focus to its Trigger. A controlled modal opened by some other button has none,
  // so remember what had focus when it opened and return there instead.
  const returnFocus = useRef<HTMLElement | null>(null);

  return (
    <RadixDialog.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger> : null}
      <AnimatePresence>
        {isOpen ? (
          <RadixDialog.Portal forceMount>
            <RadixDialog.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-[60] bg-black/70" {...overlayMotion} />
            </RadixDialog.Overlay>
            <RadixDialog.Content
              asChild
              forceMount
              onOpenAutoFocus={() => {
                returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
              }}
              onCloseAutoFocus={(event) => {
                const target = returnFocus.current;
                returnFocus.current = null;
                if (trigger || !target?.isConnected) return;
                event.preventDefault();
                target.focus();
              }}
              // Without a description, tell Radix there is none rather than pointing at a missing node.
              {...(description ? {} : { 'aria-describedby': undefined })}
            >
              <motion.div
                {...panelMotion}
                className={cx(
                  'fixed z-[61] flex flex-col border-gp-fg-1/[0.12] bg-gp-card text-gp-fg-1 shadow-gp-pop focus:outline-none',
                  drawer
                    ? 'bottom-0 right-0 top-0 w-[min(520px,100vw)] border-l'
                    : 'inset-x-4 top-[10vh] mx-auto max-h-[80vh] max-w-lg rounded-lg border',
                  className,
                )}
              >
                <div className="flex items-start justify-between gap-4 border-b border-gp-line px-6 py-4 max-md:px-4">
                  <div className="min-w-0">
                    <RadixDialog.Title className="text-xl/tight font-semibold text-gp-fg-1">{title}</RadixDialog.Title>
                    {description ? (
                      <RadixDialog.Description className="mt-1 text-[15px]/normal text-gp-fg-2">
                        {description}
                      </RadixDialog.Description>
                    ) : null}
                  </div>
                  <RadixDialog.Close className={iconButtonClasses} aria-label={closeLabel}>
                    <X aria-hidden="true" />
                  </RadixDialog.Close>
                </div>
                {children ? (
                  <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 text-[15px]/normal text-gp-fg-2 max-md:px-4">
                    {children}
                  </div>
                ) : null}
                {footer ? (
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-gp-line px-6 py-4 max-md:px-4">
                    {footer}
                  </div>
                ) : null}
              </motion.div>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RadixDialog.Root>
  );
};
