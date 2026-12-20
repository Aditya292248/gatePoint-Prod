// The decision log for the Activity page: GET /v1/dashboard/audit (one page of entries, newest
// first) and GET /v1/dashboard/audit/verify (recomputes the tenant's hash chain).
import { gatewayRequest } from './api';

export type AuditTone = 'allow' | 'ask' | 'block' | 'info' | 'neutral';

export interface AuditEntry {
  /** A decimal string: seq is a bigint in the gateway. */
  seq: string;
  at: string;
  kind: string;
  hash: string;
  prevHash: string;
  /** Exactly what was hashed. */
  payload: unknown;
  toolCallId: string | null;
  approvalId: string | null;
  actionId: string | null;
  agent: { id: string; name: string | null } | null;
  /** The gateway's plain-language line, e.g. "Denied by Aditya in the dashboard". */
  line: string;
  tone: AuditTone;
}

export interface AuditPage {
  entries: AuditEntry[];
  /** Opaque: pass as `cursor` for the next (older) page; null on the last page. */
  nextCursor: string | null;
}

export interface AuditFilters {
  kind?: string;
  agentId?: string;
  toolCallId?: string;
}

export type ChainStatus =
  | { ok: true; checked: number; verifiedAt: string }
  | { ok: false; checked: number; firstBadSeq: string; verifiedAt: string };

/** The kinds the gateway records, labelled for the kind filter. */
export const AUDIT_KINDS: Array<{ value: string; label: string }> = [
  { value: 'call.requested', label: 'Requests' },
  { value: 'policy.decided', label: 'Rule decisions' },
  { value: 'approval.requested', label: 'Approval requests' },
  { value: 'approval.decided', label: 'Approvals and denials' },
  { value: 'call.executed', label: 'Results' },
  { value: 'call.outcome_unknown', label: 'Unknown outcomes' },
  { value: 'rule.changed', label: 'Rule changes' },
  { value: 'connection.added', label: 'Connections added' },
  { value: 'connection.revoked', label: 'Connections removed' },
];

export const AUDIT_PAGE_SIZE = 50;

export function fetchAuditPage(
  filters: AuditFilters,
  cursor?: string | null,
  limit: number = AUDIT_PAGE_SIZE,
): Promise<AuditPage> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  if (filters.kind) query.set('kind', filters.kind);
  if (filters.agentId) query.set('agent_id', filters.agentId);
  if (filters.toolCallId) query.set('tool_call_id', filters.toolCallId);
  return gatewayRequest<AuditPage>(`/v1/dashboard/audit?${query}`);
}

export function verifyAuditChain(): Promise<ChainStatus> {
  return gatewayRequest<ChainStatus>('/v1/dashboard/audit/verify');
}

/** A signed checkpoint as the gateway exports it: kept as parsed JSON, so the file is saved and sent back unchanged. */
export interface CheckpointFile {
  statement: { seq: string; tenantId: string; hash: string; at: string; keyId: string; [key: string]: unknown };
  signature: string;
  publicKey?: string;
}

export type CheckpointFailure =
  'unknown_key' | 'bad_signature' | 'wrong_tenant' | 'truncated' | 'chain_broken' | 'hash_mismatch';

export type CheckpointResult =
  | { ok: true; seq: string; checked: number; verifiedAt: string }
  | { ok: false; reason: CheckpointFailure; seq?: string; firstBadSeq?: string; lastSeq?: string | null };

/** GET /v1/dashboard/audit/checkpoint: the chain head, signed. Rejects with a GatewayError (503: no CA key set up). */
export function fetchCheckpoint(): Promise<CheckpointFile> {
  return gatewayRequest<CheckpointFile>('/v1/dashboard/audit/checkpoint');
}

/** POST /v1/dashboard/audit/checkpoint/verify: checks a kept checkpoint against the chain as it is now. */
export function verifyCheckpointFile(checkpoint: unknown): Promise<CheckpointResult> {
  return gatewayRequest<CheckpointResult>('/v1/dashboard/audit/checkpoint/verify', {
    method: 'POST',
    body: JSON.stringify(checkpoint),
  });
}

/** The workspace's agents, for the agent filter. */
export async function fetchAgentOptions(): Promise<Array<{ id: string; name: string }>> {
  const body = await gatewayRequest<{ agents: Array<{ id: string; name: string }> }>('/v1/dashboard/agents');
  return body.agents.map(({ id, name }) => ({ id, name }));
}
