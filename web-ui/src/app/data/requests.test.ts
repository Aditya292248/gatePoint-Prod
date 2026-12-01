// toRequest keeps the policy decision and the execution outcome apart, from a call's decision log
// entries: allowed then ran, allowed then failed, blocked, held then approved / denied / expired, and
// an outcome the gateway could not know. Negative cases: an allowed call with no outcome is "Executing"
// only for a short while, then "No result recorded", never "Completed"; a search with no matching word
// finds nothing.
import { describe, expect, it } from 'vitest';
import { auditEntry } from '../../test/auditFixture';
import { groupEntries } from '../pages/activity/timeline';
import type { AuditEntry, AuditTone } from './audit';
import { approvalExecution, requestHref, searchRequests, toRequest } from './requests';

const agent = { id: 'agent-1', name: 'Inbox agent' };
const call = { toolCallId: 'call-1', agent };

let seq = 0;
const entry = (kind: string, tone: AuditTone, extra: Partial<AuditEntry> = {}) =>
  auditEntry(++seq, kind, `${kind} line`, tone, { ...call, ...extra });

const requestOf = (entries: AuditEntry[], now = Date.UTC(2026, 10, 15, 10, 43)) =>
  toRequest(groupEntries(entries)[0], now);

const requested = () => entry('call.requested', 'neutral');

describe('toRequest', () => {
  it('an allowed call that ran: Allowed, Completed', () => {
    const request = requestOf([requested(), entry('policy.decided', 'allow'), entry('call.executed', 'allow')]);
    expect(request).toMatchObject({
      id: 'call-1',
      agentName: 'Inbox agent',
      decision: 'allow',
      execution: 'completed',
    });
    expect(request.title).toBe('call.requested line');
  });

  it('an allowed call that failed when it ran: Allowed, Failed', () => {
    expect(requestOf([requested(), entry('policy.decided', 'allow'), entry('call.executed', 'block')])).toMatchObject({
      decision: 'allow',
      execution: 'failed',
    });
  });

  it('a blocked call: Blocked, Did not run', () => {
    expect(requestOf([requested(), entry('policy.decided', 'block')])).toMatchObject({
      decision: 'block',
      execution: 'not_run',
    });
  });

  it('a held call: Approval required, then each way an approval can end', () => {
    const held = () => [
      requested(),
      entry('policy.decided', 'ask'),
      entry('approval.requested', 'ask', { approvalId: 'approval-1' }),
    ];
    const waiting = requestOf(held());
    expect(waiting).toMatchObject({ decision: 'ask', execution: 'awaiting_approval', approvalId: 'approval-1' });
    expect(requestHref(waiting)).toBe('/approvals/approval-1');

    const decided = (payload: Record<string, unknown>) =>
      entry('approval.decided', 'neutral', { approvalId: 'approval-1', payload: { toolCallId: 'call-1', ...payload } });
    expect(requestOf([...held(), decided({ decision: 'approved' })]).execution).toBe('waiting_execution');
    expect(requestOf([...held(), decided({ decision: 'denied' })]).execution).toBe('denied');
    expect(requestOf([...held(), decided({ decision: 'denied', reason: 'expired' })]).execution).toBe('expired');
    expect(
      requestOf([...held(), decided({ decision: 'approved' }), entry('call.outcome_unknown', 'ask')]).execution,
    ).toBe('unknown_outcome');
  });

  it('an allowed call with no outcome is Executing only briefly, never Completed', () => {
    const entries = [requested(), entry('policy.decided', 'allow')];
    const decidedAt = Date.parse(entries[1].at);
    expect(requestOf(entries, decidedAt + 10_000).execution).toBe('executing');
    expect(requestOf(entries, decidedAt + 10 * 60_000).execution).toBe('not_recorded');
    expect(requestHref(requestOf(entries))).toBe('/activity?request=call-1');
  });
});

describe('approvalExecution', () => {
  it('reads the approvals API status and the call outcome', () => {
    expect(approvalExecution({ status: 'pending', outcome: 'approval_pending' })).toBe('awaiting_approval');
    expect(approvalExecution({ status: 'approved', outcome: 'approved' })).toBe('waiting_execution');
    expect(approvalExecution({ status: 'approved', outcome: 'executing' })).toBe('executing');
    expect(approvalExecution({ status: 'approved', outcome: 'succeeded' })).toBe('completed');
    expect(approvalExecution({ status: 'approved', outcome: 'failed' })).toBe('failed');
    expect(approvalExecution({ status: 'approved', outcome: 'outcome_unknown' })).toBe('unknown_outcome');
    expect(approvalExecution({ status: 'denied', outcome: 'denied' })).toBe('denied');
    expect(approvalExecution({ status: 'expired', outcome: 'denied' })).toBe('expired');
  });
});

describe('searchRequests', () => {
  const request = requestOf([requested(), entry('policy.decided', 'allow')]);

  it('matches every word against the request and the agent, ignoring case', () => {
    expect(searchRequests([request], 'INBOX requested')).toHaveLength(1);
    expect(searchRequests([request], '')).toHaveLength(1);
  });

  it('finds nothing when a word matches neither', () => {
    expect(searchRequests([request], 'inbox invoices')).toHaveLength(0);
  });
});
