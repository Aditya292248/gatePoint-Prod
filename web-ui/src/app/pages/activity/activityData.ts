// The chain verification, run when Activity opens and again on "Check again". Only the newest check
// may set the result.
import { useCallback, useEffect, useRef, useState } from 'react';
import { verifyAuditChain, type ChainStatus } from '../../data/audit';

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
