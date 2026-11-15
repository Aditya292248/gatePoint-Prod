import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { ToastContext, type ShowToast, type ToastTone } from './toastContext';
import { cx, popShadow } from './styles';

/** Small toast at the bottom of the screen, as in the mockups: a confirmation, or an error (which stays longer). */
export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState<ToastTone>('success');
  const [visible, setVisible] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const show = useCallback<ShowToast>((next, options) => {
    const nextTone = options?.tone ?? 'success';
    setMessage(next);
    setTone(nextTone);
    setVisible(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setVisible(false), nextTone === 'error' ? 6000 : 2200);
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        role="status"
        aria-live={tone === 'error' ? 'assertive' : 'polite'}
        data-tone={tone}
        className={cx(
          'pointer-events-none fixed bottom-6 left-1/2 z-[90] flex max-w-[min(560px,calc(100vw-32px))] -translate-x-1/2 items-center gap-2.5 rounded-xl border bg-[#0e0e0e] px-4 py-3 text-sm/normal text-gray-200 transition-all duration-200',
          tone === 'error' ? 'border-gp-block-tint/40' : 'border-gp-allow-tint/30',
          popShadow,
          visible ? 'translate-y-0 opacity-100' : 'translate-y-5 opacity-0',
        )}
      >
        {message && tone === 'error' ? (
          <AlertCircle className="h-5 w-5 shrink-0 text-gp-block-dot" aria-hidden="true" />
        ) : message ? (
          <CheckCircle2 className="h-5 w-5 shrink-0 text-gp-allow-dot" aria-hidden="true" />
        ) : null}
        <span>{message}</span>
      </div>
    </ToastContext.Provider>
  );
};
