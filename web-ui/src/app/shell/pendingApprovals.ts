import { createContext, useContext } from 'react';

export interface PendingApprovals {
  /** Approvals waiting for an answer; null until the first count arrives. */
  count: number | null;
  /** Pages that load the pending list pass its count up, so the badge never lags behind them. */
  setCount: (count: number) => void;
}

export const PendingApprovalsContext = createContext<PendingApprovals>({ count: null, setCount: () => undefined });

export const usePendingApprovals = () => useContext(PendingApprovalsContext);
