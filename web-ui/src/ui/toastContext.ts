import { createContext, useContext } from 'react';

export type ToastTone = 'success' | 'info' | 'warning' | 'error';

export interface ToastOptions {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** Milliseconds before it closes on its own; defaults to the provider's duration. */
  duration?: number;
  /** One optional action, such as Undo. `altText` says how to do the same without the toast. */
  action?: { label: string; altText: string; onClick: () => void };
}

export interface ToastApi {
  /** Shows a toast and returns its id. */
  toast: (options: ToastOptions) => string;
  dismiss: (id: string) => void;
}

const missingProvider = () => {
  throw new Error('useToast must be used inside <ToastProvider>.');
};

export const ToastContext = createContext<ToastApi>({ toast: missingProvider, dismiss: missingProvider });

export const useToast = () => useContext(ToastContext);
