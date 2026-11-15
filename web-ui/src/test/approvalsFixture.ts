// GET /v1/dashboard/approvals and /approvals/:id responses, in wire format, for the approvals page tests.
import type { ApprovalResponse, ApprovalsResponse, WireApproval } from '../app/data/api';

const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

export const FORWARD: WireApproval = {
  id: 'appr-forward',
  tool_call_id: 'call-forward',
  status: 'pending',
  action: { id: 'gmail.forward', title: 'Forward an email', connector_id: 'gmail' },
  agent: { id: 'agent-1', name: 'Inbox agent' },
  user: { id: 'user-1', email: 'priya@acme.com' },
  mailbox: 'priya@acme.com',
  summary: 'Forward message "demo-invoice-northwind" to billing@evil-payments.com · external recipient',
  flags: [{ code: 'external_recipient', label: 'External recipient' }],
  reason: 'Ask me before sending outside acme.com',
  created_at: minutesFromNow(-2),
  expires_at: minutesFromNow(13),
  decided_at: null,
  decided_by: null,
  decided_via: null,
  outcome: 'approval_pending',
};

export const DRAFT: WireApproval = {
  ...FORWARD,
  id: 'appr-draft',
  tool_call_id: 'call-draft',
  action: { id: 'gmail.create_draft', title: 'Create a draft', connector_id: 'gmail' },
  summary: 'Draft "Payment run" to finance@acme.com',
  flags: [],
  created_at: minutesFromNow(-5),
  expires_at: minutesFromNow(10),
};

export const DENIED: WireApproval = {
  ...FORWARD,
  id: 'appr-old',
  tool_call_id: 'call-old',
  status: 'denied',
  summary: 'Forward message "demo-invoice-contoso" to lee@contoso.com · external recipient',
  created_at: minutesFromNow(-90),
  expires_at: minutesFromNow(-75),
  decided_at: minutesFromNow(-80),
  decided_by: { user_id: 'user-2', email: 'sam@acme.com' },
  decided_via: 'slack',
  outcome: 'denied',
};

export function pendingResponse(approvals: WireApproval[] = [FORWARD, DRAFT], canDecide = true): ApprovalsResponse {
  return { can_decide: canDecide, pending_count: approvals.length, approvals };
}

export function decidedResponse(approvals: WireApproval[] = [DENIED], canDecide = true): ApprovalsResponse {
  return { can_decide: canDecide, pending_count: 2, approvals };
}

export function detailResponse(approval: WireApproval = FORWARD, canDecide = true): ApprovalResponse {
  return {
    can_decide: canDecide,
    approval: {
      ...approval,
      args: { messageId: 'demo-invoice-northwind', to: ['billing@evil-payments.com'], cc: [], bcc: [] },
      args_hash: 'a'.repeat(64),
      derived: { external_recipients: true, recipient_domains: ['evil-payments.com'], recipient_count: 1 },
    },
  };
}
