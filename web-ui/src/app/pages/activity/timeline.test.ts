// Grouping decision log entries by tool call, and the times and labels Activity shows. Negative
// cases: entries without a tool call are not merged into one another, and a page that repeats an
// entry does not show it twice.
import { describe, expect, it } from 'vitest';

import { AUDIT_ENTRIES, FORWARD_CALL, READ_CALL, auditEntry } from '../../../test/auditFixture';
import { eventLabel, exactTime, groupEntries, mergeEntries, timeAgo } from './timeline';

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

describe('times and labels', () => {
  const at = '2026-11-15T10:42:05.000Z';
  const base = Date.parse(at);

  it('says how long ago, then the date after a week', () => {
    expect(timeAgo(at, base + 10_000)).toBe('just now');
    expect(timeAgo(at, base + 4 * 60_000)).toBe('4 min ago');
    expect(timeAgo(at, base + 2 * 3_600_000)).toBe('2 h ago');
    expect(timeAgo(at, base + 3 * 86_400_000)).toBe('3 days ago');
    expect(timeAgo(at, base + 30 * 86_400_000)).toMatch(/2026/);
  });

  it('gives the exact time to the second', () => {
    expect(exactTime(at)).toBe(
      new Date(at).toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    );
    expect(exactTime(at)).toMatch(/2026/);
  });

  it('names each kind of event, and falls back to the raw kind', () => {
    expect(eventLabel('policy.decided')).toBe('Policy decision');
    expect(eventLabel('rule.changed')).toBe('Rule change');
    expect(eventLabel('something.new')).toBe('something.new');
  });
});
