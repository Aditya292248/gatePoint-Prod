import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { verifyAuditChain, type ChainStatus } from '../../data/audit';
import { checkedAgo } from './timeline';
import { cx } from '../../../ui';

type State =
  | { status: 'checking'; last?: ChainStatus }
  | { status: 'done'; result: ChainStatus }
  | { status: 'error'; message: string };

const shell =
  'inline-flex items-center gap-2.5 rounded-xl border px-3.5 py-2 text-left text-sm/tight transition-colors duration-gp-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gp-focus [&_svg]:h-5 [&_svg]:w-5 [&_svg]:shrink-0';

/**
 * Calls the verify endpoint on mount and on click. Verified: "Chain verified ✓ · N entries · just
 * now"; broken: a red "Chain broken at entry #seq". Results are announced through hidden status and
 * alert regions that stay mounted, so screen readers hear each change once.
 */
const ChainBadge: React.FC<{ onResult?: (result: ChainStatus) => void }> = ({ onResult }) => {
  const [state, setState] = useState<State>({ status: 'checking' });
  const [now, setNow] = useState(() => Date.now());
  // Only the latest run may set the result: a click during the first check must not be overwritten by it.
  const latest = useRef(0);

  const run = useCallback(() => {
    const id = ++latest.current;
    return verifyAuditChain().then(
      (result) => {
        if (id !== latest.current) return;
        setNow(Date.now());
        setState({ status: 'done', result });
        onResult?.(result);
      },
      (error: unknown) => {
        if (id !== latest.current) return;
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Could not verify the chain.',
        });
      },
    );
  }, [onResult]);

  useEffect(() => {
    void run();
  }, [run]);

  const verify = () => {
    setState((previous) => ({ status: 'checking', last: previous.status === 'done' ? previous.result : undefined }));
    void run();
  };

  // Keeps "N min ago" current.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const result = state.status === 'done' ? state.result : state.status === 'checking' ? state.last : undefined;
  const checking = state.status === 'checking';
  const title = 'Each entry includes a fingerprint of the one before it, so a changed or missing entry is detected.';

  let badge: React.ReactNode;
  if (state.status === 'error') {
    badge = (
      <button type="button" onClick={verify} className={cx(shell, 'border-gp-muted/60 bg-gp-card text-gray-300')}>
        <RefreshCw aria-hidden="true" />
        <span>
          <b className="block font-semibold text-white">Could not verify the chain</b>
          <span className="text-xs text-gray-400">{state.message} Try again.</span>
        </span>
      </button>
    );
  } else if (result && !result.ok) {
    badge = (
      <button
        type="button"
        onClick={verify}
        title={title}
        aria-busy={checking || undefined}
        className={cx(shell, 'border-gp-block-tint/50 bg-gp-block-tint/15 text-gp-block')}
      >
        <ShieldAlert aria-hidden="true" />
        <span>
          <b className="block font-semibold">Chain broken at entry #{result.firstBadSeq}</b>
          <span className="text-xs text-gp-block/80">
            {result.checked} {result.checked === 1 ? 'entry' : 'entries'} verified before it ·{' '}
            {checking ? 'checking again…' : checkedAgo(result.verifiedAt, now)}
          </span>
        </span>
      </button>
    );
  } else {
    badge = (
      <button
        type="button"
        onClick={verify}
        title={title}
        aria-busy={checking || undefined}
        className={cx(
          shell,
          result
            ? 'border-gp-allow-tint/30 bg-gp-allow-tint/10 text-gp-allow hover:bg-gp-allow-tint/15'
            : 'border-gp-muted/60 bg-gp-card text-gray-300',
        )}
      >
        {result ? (
          <ShieldCheck aria-hidden="true" />
        ) : (
          <RefreshCw aria-hidden="true" className="motion-safe:animate-spin" />
        )}
        <span>
          <b className="block font-semibold">{result ? 'Chain verified ✓' : 'Verifying chain…'}</b>
          {result ? (
            <span className="text-xs text-gp-allow/80">
              {result.checked} {result.checked === 1 ? 'entry' : 'entries'} ·{' '}
              {checking ? 'checking again…' : checkedAgo(result.verifiedAt, now)}
            </span>
          ) : null}
        </span>
      </button>
    );
  }

  // Announced only when a check finishes, not on every "N min ago" tick.
  const done = state.status === 'done' ? state.result : null;
  return (
    <>
      {badge}
      <span role="status" className="sr-only">
        {done?.ok ? `Chain verified, ${done.checked} ${done.checked === 1 ? 'entry' : 'entries'}.` : ''}
        {state.status === 'error' ? `Could not verify the chain. ${state.message}` : ''}
      </span>
      <span role="alert" className="sr-only">
        {done && !done.ok ? `Chain broken at entry #${done.firstBadSeq}.` : ''}
      </span>
    </>
  );
};

export default ChainBadge;
