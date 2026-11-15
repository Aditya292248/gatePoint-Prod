// Grouping decision log entries by tool call. Negative cases: entries without a tool call are not
// merged into one another, and a page that repeats an entry does not show it twice.
import { describe, expect, it } from 'vitest';

import { AUDIT_ENTRIES, FORWARD_CALL, READ_CALL, auditEntry } from '../../../test/auditFixture';
import { groupEntries, mergeEntries } from './timeline';

describe('groupEntries', () => {
  it('groups by tool call in chain order, newest group first', () => {
    const groups = groupEntries(AUDIT_ENTRIES);
    expect(groups.map((group) => group.key)).toEqual([`call:${READ_CALL}`, `call:${FORWARD_CALL}`, 'seq:1', 'seq:0']);

    const forward = groups[1];
    expect(forward.entries.map((entry) => entry.kind)).toEqual([
      'call.requested',
      'policy.decided',
      'approval.requested',
      'approval.decided',
    ]);
    expect(forward).toMatchObject({
      title: 'Claude · Priya asked to forward an email to billing@evil-payments.com',
      agentName: 'Claude',
      outcome: { tone: 'block', label: 'Denied' },
    });
    expect(groups[0].outcome).toEqual({ tone: 'allow', label: 'Done' });
    expect(groups[2].outcome).toBeNull();
  });

  it('orders a group by its latest entry, so a call decided later moves up', () => {
    const late = auditEntry(9, 'approval.decided', 'Approved by Aditya in Slack', 'allow', {
      toolCallId: 'call-old',
      payload: { decision: 'approved' },
    });
    const early = auditEntry(2, 'call.requested', 'Claude asked to forward an email', 'neutral', {
      toolCallId: 'call-old',
    });
    const middle = auditEntry(5, 'rule.changed', 'Priya changed a rule', 'info');
    const groups = groupEntries([late, middle, early]);
    expect(groups.map((group) => group.key)).toEqual(['call:call-old', 'seq:5']);
    expect(groups[0]).toMatchObject({ title: 'Claude asked to forward an email', outcome: { label: 'Approved' } });
  });

  it('labels where a call ended up', () => {
    const last = (kind: string, tone: 'allow' | 'ask' | 'block', payload: unknown = {}) =>
      groupEntries([auditEntry(1, kind, 'x', tone, { toolCallId: 'c', payload })])[0].outcome?.label;
    expect(last('policy.decided', 'block')).toBe('Blocked');
    expect(last('approval.requested', 'ask')).toBe('Waiting for approval');
    expect(last('call.executed', 'block')).toBe('Failed');
    expect(last('call.outcome_unknown', 'ask')).toBe('Outcome unknown');
  });
});

describe('mergeEntries', () => {
  it('appends an older page without repeating entries', () => {
    const merged = mergeEntries(AUDIT_ENTRIES.slice(0, 4), AUDIT_ENTRIES.slice(3));
    expect(merged.map((entry) => entry.seq)).toEqual(AUDIT_ENTRIES.map((entry) => entry.seq));
  });
});
