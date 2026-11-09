import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { ToastContext } from './toastContext';
import { cx, popShadow } from './styles';

/** Small confirmation toast at the bottom of the screen, as in the mockups. */
export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [message, setMessage] = useState('');
  const [visible, setVisible] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const show = useCallback((next: string) => {
    setMessage(next);
    setVisible(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setVisible(false), 2200);
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className={cx(
          'pointer-events-none fixed bottom-6 left-1/2 z-[90] flex -translate-x-1/2 items-center gap-2.5 rounded-xl border border-gp-allow-tint/30 bg-[#0e0e0e] px-4 py-3 text-sm/normal text-gray-200 transition-all duration-200',
          popShadow,
          visible ? 'translate-y-0 opacity-100' : 'translate-y-5 opacity-0',
        )}
      >
        {message ? <CheckCircle2 className="h-5 w-5 shrink-0 text-gp-allow-dot" aria-hidden="true" /> : null}
        <span>{message}</span>
      </div>
    </ToastContext.Provider>
  );
};
