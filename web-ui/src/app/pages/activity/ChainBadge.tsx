import React, { useCallback, useEffect, useState } from 'react';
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
 * now"; broken: a red "Chain broken at entry #seq", announced as an alert.
 */
const ChainBadge: React.FC<{ onResult?: (result: ChainStatus) => void }> = ({ onResult }) => {
  const [state, setState] = useState<State>({ status: 'checking' });
  const [now, setNow] = useState(() => Date.now());

  const run = useCallback(
    () =>
      verifyAuditChain().then(
        (result) => {
          setNow(Date.now());
          setState({ status: 'done', result });
          onResult?.(result);
        },
        (error: unknown) =>
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'Could not verify the chain.',
          }),
      ),
    [onResult],
  );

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

  if (state.status === 'error') {
    return (
      <button type="button" onClick={verify} className={cx(shell, 'border-gp-muted/60 bg-gp-card text-gray-300')}>
        <RefreshCw aria-hidden="true" />
        <span>
          <b className="block font-semibold text-white">Could not verify the chain</b>
          <span className="text-xs text-gray-400">{state.message} Try again.</span>
        </span>
      </button>
    );
  }

  if (result && !result.ok) {
    return (
      <div role="alert" className="contents">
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
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={verify}
      title={title}
      aria-busy={checking || undefined}
      aria-live="polite"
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
};

export default ChainBadge;
