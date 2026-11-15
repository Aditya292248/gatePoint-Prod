// Decision log entries in the gateway's wire format (GET /v1/dashboard/audit), for the Activity page
// tests: the demo story (a forward to an outside address, held by a rule and denied), an allowed
// read by another agent, and a rule change.
import type { AuditEntry, AuditTone } from '../app/data/audit';

export const CLAUDE = { id: 'agent-claude', name: 'Claude' };
export const READER = { id: 'agent-reader', name: 'Reader' };
export const FORWARD_CALL = 'call-forward';
export const READ_CALL = 'call-read';

export function auditEntry(
  seq: number,
  kind: string,
  line: string,
  tone: AuditTone,
  extra: Partial<AuditEntry> = {},
): AuditEntry {
  const hash = `${seq.toString(16).padStart(4, '0')}${'ab'.repeat(30)}`;
  return {
    seq: String(seq),
    at: new Date(Date.UTC(2026, 10, 15, 10, 42, seq)).toISOString(),
    kind,
    hash,
    prevHash: seq === 0 ? '0'.repeat(64) : `${(seq - 1).toString(16).padStart(4, '0')}${'ab'.repeat(30)}`,
    payload: { toolCallId: extra.toolCallId ?? undefined, kind },
    toolCallId: null,
    approvalId: null,
    actionId: null,
    agent: null,
    line,
    tone,
    ...extra,
  };
}

const forward = { toolCallId: FORWARD_CALL, actionId: 'gmail.forward', agent: CLAUDE };
const read = { toolCallId: READ_CALL, actionId: 'gmail.get_message', agent: READER };

/** Newest first, as the gateway sends them. */
export const AUDIT_ENTRIES: AuditEntry[] = [
  auditEntry(8, 'call.executed', 'Gmail read ran in 212 ms', 'allow', read),
  auditEntry(7, 'policy.decided', 'Gmail read is set to Allow for Reader', 'allow', read),
  auditEntry(6, 'call.requested', 'Reader · Priya asked to read an email', 'neutral', read),
  auditEntry(5, 'approval.decided', 'Denied by Aditya in the dashboard', 'block', {
    ...forward,
    approvalId: 'approval-1',
    payload: { toolCallId: FORWARD_CALL, approvalId: 'approval-1', decision: 'denied', decidedVia: 'dashboard' },
  }),
  auditEntry(4, 'approval.requested', 'Held for approval', 'ask', { ...forward, approvalId: 'approval-1' }),
  auditEntry(3, 'policy.decided', "Rule 'external recipients' matched → Ask", 'ask', {
    ...forward,
    payload: { toolCallId: FORWARD_CALL, phase: 'request', effect: 'require_approval', ruleId: 'condition-1' },
  }),
  auditEntry(
    2,
    'call.requested',
    'Claude · Priya asked to forward an email to billing@evil-payments.com',
    'neutral',
    forward,
  ),
  auditEntry(1, 'rule.changed', 'Priya created the Gmail forward permission for Claude', 'info', {
    agent: CLAUDE,
  }),
  auditEntry(0, 'chain.genesis', 'Decision log started', 'neutral'),
];
