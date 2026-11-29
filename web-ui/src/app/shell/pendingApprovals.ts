import { createContext, useContext } from 'react';

export interface PendingApprovals {
  /** Approvals waiting for an answer; null until the first count arrives. */
  count: number | null;
  /** Pages that load the pending list pass its count up, so the badge never lags behind them. */
  setCount: (count: number) => void;
  /** Asks the gateway for the count now, e.g. right after an approval was answered. */
  refresh: () => void;
}

export const PendingApprovalsContext = createContext<PendingApprovals>({
  count: null,
  setCount: () => undefined,
  refresh: () => undefined,
});

export const usePendingApprovals = () => useContext(PendingApprovalsContext);
