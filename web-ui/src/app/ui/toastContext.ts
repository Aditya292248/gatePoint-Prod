import { createContext, useContext } from 'react';

export type ToastTone = 'success' | 'error';

export type ShowToast = (message: string, options?: { tone?: ToastTone }) => void;

export const ToastContext = createContext<ShowToast>(() => undefined);

export const useToast = () => useContext(ToastContext);
