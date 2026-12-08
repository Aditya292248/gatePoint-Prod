// The Activity page's "Audit tools" drawer: the result of the decision log's chain check, and the
// signed checkpoints. Integrity is claimed only from a finished check that answered ok; while a check
// runs, or when it could not run, the drawer says exactly that.
import React from 'react';
import { Button, Drawer } from '../../../ui';
import { Status } from '../../ui/kit';
import type { ChainCheck } from './activityData';
import CheckpointControls from './CheckpointControls';
import { checkedAgo } from './timeline';

const entries = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'entry' : 'entries'}`;

/** What the latest chain check found, in words. */
export const ChainResult: React.FC<{ check: ChainCheck; now: number }> = ({ check, now }) => {
  if (check.status === 'checking') {
    return (
      <p className="text-[15px]/normal text-gp-fg-2" aria-busy="true">
        Checking the log… No result yet.
      </p>
    );
  }
  if (check.status === 'error') {
    return (
      <div data-testid="chain-result">
        <Status tone="block">Could not check the log</Status>
        <p className="mt-1 text-sm/normal text-gp-fg-2">
          The check did not run to the end, so nothing is known about the log&apos;s integrity. {check.message}
        </p>
      </div>
    );
  }
  const { result } = check;
  if (!result.ok) {
    return (
      <div data-testid="chain-result">
        <Status tone="block">Verification failed at entry #{result.firstBadSeq}</Status>
        <p className="mt-1 text-sm/normal text-gp-fg-2">
          Entry #{result.firstBadSeq}, or the entry before it, was changed or removed after it was written.{' '}
          {entries(result.checked)} before it matched. Treat what Activity shows from #{result.firstBadSeq} on as
          untrusted. Checked {checkedAgo(result.verifiedAt, now)}.
        </p>
      </div>
    );
  }
  return (
    <div data-testid="chain-result">
      <Status tone="done">Audit log intact</Status>
      <p className="mt-1 text-sm/normal text-gp-fg-2">
        All {entries(result.checked)} verified against their fingerprints · checked {checkedAgo(result.verifiedAt, now)}
      </p>
    </div>
  );
};

const AuditTools: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  check: ChainCheck;
  onCheckAgain: () => void;
  now: number;
}> = ({ open, onOpenChange, check, onCheckAgain, now }) => (
  <Drawer
    open={open}
    onOpenChange={onOpenChange}
    title="Audit tools"
    description="Check that the decision log behind Activity has not been changed."
  >
    <section aria-labelledby="audit-integrity" className="flex flex-col gap-3">
      <h3 id="audit-integrity" className="text-base/snug font-semibold text-gp-fg-1">
        Log integrity
      </h3>
      <p className="text-sm/normal text-gp-fg-2">
        Each entry includes a fingerprint of the one before it, so a changed or missing entry breaks the chain.
      </p>
      <div role="status" aria-live="polite" className="rounded-md border border-gp-line bg-gp-well px-4 py-3">
        <ChainResult check={check} now={now} />
      </div>
      <div>
        <Button variant="secondary" size="sm" loading={check.status === 'checking'} onClick={onCheckAgain}>
          Check again
        </Button>
      </div>
    </section>

    <section aria-labelledby="audit-checkpoints" className="mt-6 flex flex-col gap-3 border-t border-gp-line pt-6">
      <h3 id="audit-checkpoints" className="text-base/snug font-semibold text-gp-fg-1">
        Checkpoints
      </h3>
      <CheckpointControls />
    </section>
  </Drawer>
);

export default AuditTools;
