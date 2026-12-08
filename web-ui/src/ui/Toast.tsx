import React, { useCallback, useMemo, useRef, useState } from 'react';
import * as RadixToast from '@radix-ui/react-toast';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, Info, X, XCircle, type LucideIcon } from 'lucide-react';
import { cx } from './cx';
import { useMotionPreset } from './motion';
import { buttonClasses, focusRing } from './styles';
import { ToastContext, type ToastApi, type ToastOptions, type ToastTone } from './toastContext';

const TONE: Record<ToastTone, { icon: LucideIcon; border: string; iconColor: string }> = {
  success: { icon: CheckCircle2, border: 'border-gp-allow-tint/30', iconColor: 'text-gp-allow-dot' },
  info: { icon: Info, border: 'border-gp-highlight/30', iconColor: 'text-gp-highlight' },
  warning: { icon: AlertTriangle, border: 'border-gp-ask-tint/30', iconColor: 'text-gp-ask-dot' },
  error: { icon: XCircle, border: 'border-gp-block-tint/30', iconColor: 'text-gp-block-dot' },
};

type ToastItem = ToastOptions & { id: string };

export interface ToastProviderProps {
  children: React.ReactNode;
  /** Default milliseconds before a toast closes on its own. */
  duration?: number;
}

/**
 * Hosts toasts in the bottom-right corner; call useToast().toast({...}) anywhere below it.
 * Toasts pause while hovered or focused, close with their button, Escape or a swipe right,
 * and F8 moves focus to them. Errors are announced assertively, the rest politely.
 */
export const ToastProvider: React.FC<ToastProviderProps> = ({ children, duration = 5000 }) => {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);
  const itemMotion = useMotionPreset('slideUp');
  // Sliding the remaining toasts into place is movement too, so skip it under reduced motion.
  const reduced = useReducedMotion() ?? false;

  const dismiss = useCallback((id: string) => setItems((list) => list.filter((item) => item.id !== id)), []);
  const toast = useCallback((options: ToastOptions) => {
    nextId.current += 1;
    const id = `gp-toast-${nextId.current}`;
    setItems((list) => [...list, { ...options, id }]);
    return id;
  }, []);
  const api = useMemo<ToastApi>(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <RadixToast.Provider duration={duration} swipeDirection="right" label="Notification">
      <ToastContext.Provider value={api}>{children}</ToastContext.Provider>
      <AnimatePresence initial={false}>
        {items.map((item) => {
          const tone = TONE[item.tone ?? 'success'];
          const Icon = tone.icon;
          return (
            <RadixToast.Root
              key={item.id}
              asChild
              forceMount
              open
              duration={item.duration}
              type={item.tone === 'error' ? 'foreground' : 'background'}
              onOpenChange={(open) => {
                if (!open) dismiss(item.id);
              }}
            >
              <motion.li
                layout={reduced ? false : 'position'}
                {...itemMotion}
                className={cx(
                  'flex items-start gap-3 rounded-xl border bg-gp-card px-4 py-3 text-sm/normal text-gray-200 shadow-gp-pop',
                  tone.border,
                  focusRing,
                )}
              >
                <Icon aria-hidden="true" className={cx('mt-0.5 h-5 w-5 shrink-0', tone.iconColor)} />
                <div className="min-w-0 flex-1">
                  <RadixToast.Title className="font-semibold text-gp-fg-1">{item.title}</RadixToast.Title>
                  {item.description ? (
                    <RadixToast.Description className="mt-0.5 text-gray-400">{item.description}</RadixToast.Description>
                  ) : null}
                </div>
                {item.action ? (
                  <RadixToast.Action asChild altText={item.action.altText}>
                    <button type="button" className={buttonClasses('ghost', 'sm')} onClick={item.action.onClick}>
                      {item.action.label}
                    </button>
                  </RadixToast.Action>
                ) : null}
                <RadixToast.Close
                  aria-label="Dismiss notification"
                  className={cx(
                    'grid h-6 w-6 shrink-0 place-items-center rounded-md text-gray-400 transition-colors hover:text-gp-fg-1',
                    focusRing,
                  )}
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </RadixToast.Close>
              </motion.li>
            </RadixToast.Root>
          );
        })}
      </AnimatePresence>
      <RadixToast.Viewport className="fixed bottom-6 right-6 z-[90] m-0 flex w-[min(380px,calc(100vw-2rem))] list-none flex-col gap-2 p-0 outline-none max-[640px]:bottom-4 max-[640px]:right-4" />
    </RadixToast.Provider>
  );
};
