// Data for the Activity page beyond one page of the log: the chain verification (GET
// /v1/dashboard/audit/verify), which the page starts when it opens and "Check again" repeats, and
// every entry of one tool call, for the request inspection. Only the newest check may set the result.
import { useCallback, useEffect, useRef, useState } from 'react';
import { gatewayRequest } from '../../data/api';
import { verifyAuditChain, type AuditPage, type ChainStatus } from '../../data/audit';

export type ChainCheck =
  { status: 'checking' } | { status: 'done'; result: ChainStatus } | { status: 'error'; message: string };

export function useChainCheck(): [ChainCheck, () => void] {
  const [state, setState] = useState<ChainCheck>({ status: 'checking' });
  const latest = useRef(0);

  const run = useCallback(() => {
    const id = ++latest.current;
    verifyAuditChain().then(
      (result) => id === latest.current && setState({ status: 'done', result }),
      (error: unknown) =>
        id === latest.current &&
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : 'The gateway did not answer.',
        }),
    );
  }, []);

  useEffect(() => {
    run();
    return () => {
      // Answers that arrive after the page closed are dropped.
      latest.current += 1;
    };
  }, [run]);

  const again = useCallback(() => {
    setState({ status: 'checking' });
    run();
  }, [run]);

  return [state, again];
}

/**
 * Every entry of one tool call, oldest last as the gateway sends them (GET /v1/dashboard/audit with
 * tool_call_id). A call has a handful of entries, so one page of 100 holds them all.
 */
export function fetchCallEntries(toolCallId: string): Promise<AuditPage> {
  const query = new URLSearchParams({ limit: '100', tool_call_id: toolCallId });
  return gatewayRequest<AuditPage>(`/v1/dashboard/audit?${query}`);
}
