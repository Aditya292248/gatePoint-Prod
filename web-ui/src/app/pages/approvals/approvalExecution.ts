import type { ApprovalItem } from '../../data/types';

/**
 * Approving is not running: the gateway runs an approved call once, when the agent picks up the
 * answer (its held call, or gatepoint_await_approval). What happened since, from the call's status.
 * `short` is for list rows, `long` for the request's own page. null for anything not approved.
 */
export function execution(item: ApprovalItem): { short: string; long: string; tone: 'wait' | 'ok' | 'bad' } | null {
  if (item.status !== 'approved') return null;
  switch (item.outcome) {
    case 'executing':
      return { short: 'Running now', long: 'Gatepoint is running it now.', tone: 'wait' };
    case 'succeeded':
      return { short: 'Ran once', long: 'Gatepoint ran it once, and it finished.', tone: 'ok' };
    case 'failed':
      return { short: 'Failed when run', long: 'It failed when Gatepoint ran it. Nothing was retried.', tone: 'bad' };
    case 'outcome_unknown':
      return {
        short: 'Result unknown',
        long: 'Gatepoint stopped while running it, so it may or may not have gone through. It was not retried.',
        tone: 'bad',
      };
    default:
      return {
        short: 'Waiting for the agent to pick it up',
        long: 'It runs when the agent picks up your answer.',
        tone: 'wait',
      };
  }
}

/** An approved call that has not finished running yet: its page keeps checking. */
export const stillRunning = (item: ApprovalItem) => execution(item)?.tone === 'wait';
