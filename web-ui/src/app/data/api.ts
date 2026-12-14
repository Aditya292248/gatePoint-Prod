// Typed fetchers for the signed-in app: gateway JSON in, ./types.ts shapes out, with the portal
// session cookie (and the CSRF header on writes).
import { API_BASE_URL } from '../../config';
import { csrfHeaders } from '../../utils/adminToken';
import {
  ALL_AGENTS,
  type ActionRule,
  type ActionRuleUpdate,
  type ApprovalDecision,
  type ApprovalDetail,
  type ApprovalItem,
  type ApprovalsList,
  type ApprovalStatus,
  type Decision,
  type IconName,
  type PermissionAction,
  type PermissionsData,
  type PreviewCall,
  type PreviewChange,
  type RuleChange,
  type RulePreview,
  type ConditionField,
  type RuleCondition,
  type RemovedPolicy,
  type RuleSet,
  type Verb,
  type VerbId,
} from './types';

/** A gateway error, with its code (e.g. custom_policy, insufficient_role) and message. */
export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The error's `details`, as the gateway sent them (e.g. { fields } on 422 provider_rejected). */
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

export const REMOVED_FROM_WORKSPACE = 'You were removed from this workspace. Ask an admin to add you back.';

export async function gatewayRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...csrfHeaders(init.method), ...init.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = body?.error ?? {};
    const code = typeof error.code === 'string' ? error.code : 'request_failed';
    let message = typeof error.message === 'string' ? error.message : `Request failed (${response.status}).`;
    // not_a_member: the session is valid but its membership was removed (gateway portalAuth.ts).
    if (code === 'not_a_member') message = REMOVED_FROM_WORKSPACE;
    else if (response.status === 401) message = 'Your session has expired. Sign in again.';
    else if (code === 'insufficient_role') message = 'Only workspace admins can change rules.';
    throw new GatewayError(response.status, code, message, error.details);
  }
  return body as T;
}

/** GET /v1/dashboard/tenant: the workspace and the signed-in user's role in it. */
export interface TenantInfo {
  workspaceName: string;
  /** The membership role as the gateway names it. */
  role: 'ADMIN' | 'REVIEWER' | 'VIEWER';
  /** The signed-in user's id (their own permissions); null from an older gateway. */
  userId: string | null;
}

export async function fetchTenant(): Promise<TenantInfo> {
  const response = await gatewayRequest<{
    tenant: { id: string; name: string };
    role: TenantInfo['role'];
    user_id?: string | null;
  }>('/v1/dashboard/tenant');
  return { workspaceName: response.tenant.name, role: response.role, userId: response.user_id ?? null };
}

// ---------- Permissions: GET/PATCH /v1/dashboard/rules ----------

type WireEffect = 'ALLOW' | 'ASK' | 'BLOCK';

interface WireCondition {
  field: string;
  operator: string;
  value?: RuleCondition['value'];
  effect: WireEffect;
}

/** GET /v1/dashboard/rules, as the gateway sends it. */
export interface RulesResponse {
  can_edit: boolean;
  organization_domains: string[];
  connectors: Array<{
    id: string;
    name: string;
    description?: string | null;
    verb_labels?: Partial<Record<VerbId, string>>;
    /** The manifest's icon name ("mail"); older gateways leave it out. */
    icon?: string;
    /** "beta" for a connector not yet tested against the real service; older gateways leave it out. */
    status?: string | null;
    connect?: { provider: string; path: string; available: boolean } | null;
  }>;
  agents: Array<{ key: string; name: string; kind: 'SDK' | 'MCP_CLIENT' | null }>;
  actions: Array<{
    id: string;
    connector_id: string;
    verb: string;
    title: string;
    /** What it does, from the manifest; older gateways leave it out. */
    description?: string;
    risk_tier: string;
    default_effect: WireEffect;
    args: string[];
    scopes?: string[];
    condition_fields: Array<{
      field: string;
      kind: ConditionField['kind'];
      label: string;
      false_label: string | null;
      format?: 'repository' | null;
      operators: string[];
    }>;
    condition_presets?: Array<{
      id: string;
      label: string;
      description: string;
      field: string;
      operator: string;
      value: boolean | null;
      effect: WireEffect;
      entry_label: string | null;
      sentences: Record<WireEffect, string>;
    }>;
  }>;
  cells: Array<{
    agent_key: string;
    action_id: string;
    effect: WireEffect;
    source: 'cell' | 'inherited' | 'none';
    decided_by: string | null;
    overridden_by: string | null;
    conditions: WireCondition[];
    inherited_conditions: WireCondition[];
    custom: boolean;
    policy_missing: boolean;
    policy_id: string;
    policy_version: number | null;
    updated_by_user_id: string | null;
    updated_at: string | null;
  }>;
}

const FROM_WIRE: Record<WireEffect, Decision> = { ALLOW: 'allow', ASK: 'ask', BLOCK: 'block' };
const TO_WIRE: Record<Decision, WireEffect> = { allow: 'ALLOW', ask: 'ASK', block: 'BLOCK' };

/** Every connector maps its actions onto these five verbs: one grid column each, in this order. */
export const VERBS: Verb[] = [
  { id: 'read', label: 'Read' },
  { id: 'create', label: 'Create' },
  { id: 'update', label: 'Update' },
  { id: 'send', label: 'Send / Share' },
  { id: 'delete', label: 'Delete' },
];

const VERB_IDS = new Set<string>(VERBS.map((verb) => verb.id));

// The icons a connector manifest may name (CONNECTOR_ICONS in @gatepoint/connectors); anything else is a plug.
const TOOL_ICONS: ReadonlySet<string> = new Set<IconName>([
  'mail',
  'calendar',
  'hard-drive',
  'github',
  'file-text',
  'table',
  'list',
  'plug',
]);
const toolIcon = (icon: string | undefined): IconName =>
  icon !== undefined && TOOL_ICONS.has(icon) ? (icon as IconName) : 'plug';

const AGENT_LOOK: Record<'SDK' | 'MCP_CLIENT', { sub: string; icon: IconName }> = {
  MCP_CLIENT: { sub: 'AI app connected through MCP', icon: 'message-circle' },
  SDK: { sub: 'Agent using the SDK', icon: 'terminal' },
};

const conditionFromWire = (condition: WireCondition): RuleCondition => {
  const { effect, ...rest } = condition;
  return { ...rest, decision: FROM_WIRE[effect] };
};

const conditionToWire = (condition: RuleCondition): WireCondition => {
  const { decision, ...rest } = condition;
  return { ...rest, effect: TO_WIRE[decision] };
};

/**
 * The gateway's agents x actions grid as the page's tools x verbs grid. Actions keep their own
 * rules; the page groups them by tool (connector) and verb. An action with a verb the page does
 * not know is left out rather than shown in the wrong column.
 */
export function toPermissionsData(response: RulesResponse): PermissionsData {
  const unknown = response.actions.filter((action) => !VERB_IDS.has(action.verb));
  if (unknown.length) {
    // Still enforced by the gateway, just not shown: say so for whoever adds the verb.
    console.warn(
      `Permissions: not showing actions with an unknown verb: ${unknown.map((a) => `${a.id} (${a.verb})`).join(', ')}`,
    );
  }
  const actions: PermissionAction[] = response.actions
    .filter((action) => VERB_IDS.has(action.verb))
    .map((action) => ({
      id: action.id,
      toolId: action.connector_id,
      verb: action.verb as VerbId,
      title: action.title,
      args: action.args,
      scopes: action.scopes ?? [],
      description: action.description ?? null,
      riskTier: action.risk_tier,
      defaultDecision: FROM_WIRE[action.default_effect] ?? 'block',
      conditionFields: action.condition_fields.map((field) => ({
        field: field.field,
        kind: field.kind,
        label: field.label,
        falseLabel: field.false_label,
        operators: field.operators,
        format: field.format ?? null,
        presets: (action.condition_presets ?? [])
          .filter((preset) => preset.field === field.field)
          .map((preset) => ({
            id: preset.id,
            label: preset.label,
            description: preset.description,
            field: preset.field,
            operator: preset.operator,
            value: preset.value,
            decision: FROM_WIRE[preset.effect],
            entryLabel: preset.entry_label,
            sentences: {
              allow: preset.sentences.ALLOW,
              ask: preset.sentences.ASK,
              block: preset.sentences.BLOCK,
            },
          })),
      })),
    }));

  const rules: RuleSet = {};
  for (const cell of response.cells) {
    const rule: ActionRule = {
      decision: FROM_WIRE[cell.effect],
      source: cell.source === 'cell' ? 'own' : cell.source,
      conditions: cell.conditions.map(conditionFromWire),
      inheritedConditions: cell.inherited_conditions.map(conditionFromWire),
      custom: cell.custom,
      overriddenBy: cell.overridden_by,
      policyId: cell.policy_id,
    };
    (rules[cell.agent_key] ??= {})[cell.action_id] = rule;
  }

  return {
    tools: response.connectors.map((connector) => ({
      id: connector.id,
      name: connector.name,
      icon: toolIcon(connector.icon),
      description: connector.description ?? null,
      verbLabels: connector.verb_labels ?? {},
      ...(connector.status === 'beta' ? { status: 'beta' as const } : {}),
      connect: connector.connect ?? null,
    })),
    verbs: VERBS,
    agents: response.agents.map((agent) =>
      agent.key === ALL_AGENTS
        ? { id: ALL_AGENTS, name: agent.name, sub: 'Defaults for every agent', icon: 'users' }
        : { id: agent.key, name: agent.name, ...(agent.kind ? AGENT_LOOK[agent.kind] : AGENT_LOOK.SDK) },
    ),
    actions,
    rules,
    canEdit: response.can_edit,
    organizationDomains: response.organization_domains,
  };
}

const rulePath = (agentId: string, actionId: string) =>
  `/v1/dashboard/rules/${encodeURIComponent(agentId)}/${encodeURIComponent(actionId)}`;

/** Tools, verbs, agents and every rule for the permission grid. GET /v1/dashboard/rules */
export async function fetchPermissions(): Promise<PermissionsData> {
  return toPermissionsData(await gatewayRequest<RulesResponse>('/v1/dashboard/rules'));
}

/**
 * Saves several actions of one row at once: PATCH /v1/dashboard/rules/:agentKey. `agentId` is the
 * scope, ALL_AGENTS ("*") for the workspace default or one agent's id, and every change goes to that
 * row only. The gateway applies them in one transaction, so either all of them are saved or none
 * is (a custom cell, an invalid condition or a concurrent save refuses the whole batch). A reset
 * drops the agent's own rule so it follows the workspace default again.
 */
export async function saveRuleChanges(agentId: string, changes: RuleChange[]): Promise<void> {
  if (!changes.length) return;
  await gatewayRequest(`/v1/dashboard/rules/${encodeURIComponent(agentId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      changes: changes.map((change) =>
        'reset' in change
          ? { action_id: change.actionId, reset: true }
          : {
              action_id: change.actionId,
              effect: TO_WIRE[change.decision],
              conditions: change.conditions.map(conditionToWire),
            },
      ),
    }),
  });
}

/** POST /v1/dashboard/rules/:agentKey/:actionId/preview, as the gateway sends it. */
interface WirePreview {
  action_id: string;
  evaluated: number;
  skipped_without_snapshot: number;
  counts: { changed: number; unchanged: number; changes: Array<{ from: WireEffect; to: WireEffect; count: number }> };
  calls: Array<{
    id: string;
    agent: { id: string; name: string };
    at: string;
    summary: string;
    then: WireEffect;
    now: WireEffect;
    changed: boolean;
  }>;
  limits: string[];
}

/**
 * How the cell's recent requests would have been decided with these rules: one
 * POST /v1/dashboard/rules/:agentKey/:actionId/preview per action, in parallel, combined into one
 * answer. Nothing is saved. Fails if any of them does.
 */
export async function previewRules(
  agentId: string,
  updates: ActionRuleUpdate[],
  signal?: AbortSignal,
): Promise<RulePreview> {
  const answers = await Promise.all(
    updates.map(async (update) => ({
      actionId: update.actionId,
      wire: await gatewayRequest<WirePreview>(`${rulePath(agentId, update.actionId)}/preview`, {
        method: 'POST',
        signal,
        body: JSON.stringify({ effect: TO_WIRE[update.decision], conditions: update.conditions.map(conditionToWire) }),
      }),
    })),
  );

  const changes: PreviewChange[] = answers.flatMap(({ actionId, wire }) =>
    wire.counts.changes.map((change) => ({
      actionId,
      from: FROM_WIRE[change.from],
      to: FROM_WIRE[change.to],
      count: change.count,
    })),
  );
  const calls: PreviewCall[] = answers
    .flatMap(({ actionId, wire }) =>
      wire.calls
        .filter((call) => call.changed)
        .map((call) => ({
          id: call.id,
          actionId,
          agentName: call.agent.name,
          at: call.at,
          summary: call.summary,
          then: FROM_WIRE[call.then],
          now: FROM_WIRE[call.now],
        })),
    )
    .sort((a, b) => b.at.localeCompare(a.at));

  return {
    evaluated: answers.reduce((n, { wire }) => n + wire.evaluated, 0),
    skipped: answers.reduce((n, { wire }) => n + wire.skipped_without_snapshot, 0),
    unchanged: answers.reduce((n, { wire }) => n + wire.counts.unchanged, 0),
    changes,
    calls,
    limits: [...new Set(answers.flatMap(({ wire }) => wire.limits))],
  };
}

/**
 * Removes hand-written (custom) policies: one DELETE /v1/dashboard/policies/:policyId per id, one
 * after another. A custom grid rule becomes Block on its cell (never looser than it was); any other
 * hand-written policy stops applying, so the grid decides those actions again. Stops at the first error.
 */
export async function removePolicies(policyIds: string[], onRemoved?: (removed: RemovedPolicy) => void): Promise<void> {
  for (const policyId of policyIds) {
    const response = await gatewayRequest<{
      replaced_by: { agent_key: string; action_id: string } | null;
    }>(`/v1/dashboard/policies/${encodeURIComponent(policyId)}`, { method: 'DELETE' });
    const replaced = response?.replaced_by ?? null;
    onRemoved?.({
      policyId,
      replacedBy: replaced ? { agentId: replaced.agent_key, actionId: replaced.action_id } : null,
    });
  }
}

// ---------- Approvals: GET /v1/dashboard/approvals, POST /v1/dashboard/tool-calls/:callId/approve|deny ----------

/** One item of GET /v1/dashboard/approvals, as the gateway sends it. */
export interface WireApproval {
  id: string;
  tool_call_id: string;
  status: ApprovalStatus;
  action: { id: string; title: string; connector_id: string | null };
  agent: { id: string; name: string };
  user: { id: string; email: string | null } | null;
  mailbox: string | null;
  summary: string;
  flags: Array<{ code: string; label: string }>;
  reason: string | null;
  created_at: string;
  expires_at: string | null;
  decided_at: string | null;
  decided_by: { user_id: string; email: string | null } | null;
  decided_via: 'dashboard' | 'slack' | 'system' | null;
  outcome: string;
  /** Absent from an older gateway. */
  can_decide?: boolean;
  execution_id?: string | null;
}

export interface ApprovalsResponse {
  can_decide: boolean;
  pending_count: number;
  approvals: WireApproval[];
}

export interface ApprovalResponse {
  can_decide: boolean;
  approval: WireApproval & { args: unknown; args_hash: string | null; derived: Record<string, unknown> };
}

const approvalFromWire = (item: WireApproval): ApprovalItem => ({
  id: item.id,
  toolCallId: item.tool_call_id,
  status: item.status,
  actionId: item.action.id,
  actionTitle: item.action.title,
  agentId: item.agent.id,
  agentName: item.agent.name,
  userId: item.user?.id ?? null,
  userEmail: item.user?.email ?? null,
  mailbox: item.mailbox,
  summary: item.summary,
  flags: item.flags,
  reason: item.reason,
  createdAt: item.created_at,
  expiresAt: item.expires_at,
  decidedAt: item.decided_at,
  decidedBy: item.decided_by?.email ?? null,
  decidedVia: item.decided_via,
  outcome: item.outcome,
  executionId: item.execution_id ?? null,
  canDecide: item.can_decide ?? null,
});

/** Pending (newest first) or decided approvals, and the pending count. */
export async function fetchApprovals(status: 'pending' | 'decided', limit?: number): Promise<ApprovalsList> {
  const query = new URLSearchParams({ status });
  if (limit) query.set('limit', String(limit));
  const response = await gatewayRequest<ApprovalsResponse>(`/v1/dashboard/approvals?${query}`);
  return {
    canDecide: response.can_decide,
    pendingCount: response.pending_count,
    approvals: response.approvals.map(approvalFromWire),
  };
}

/** One approval with its arguments, for the Details view. */
export async function fetchApproval(approvalId: string): Promise<ApprovalDetail> {
  const response = await gatewayRequest<ApprovalResponse>(`/v1/dashboard/approvals/${encodeURIComponent(approvalId)}`);
  const { args, args_hash: argsHash, derived } = response.approval;
  return {
    canDecide: response.can_decide,
    approval: { ...approvalFromWire(response.approval), args, argsHash, derived },
  };
}

/**
 * Approves or denies a held call. Approving does not run it here: the agent's waiting request
 * runs it, once. A 409 means someone already decided it, or it expired.
 */
export async function decideApproval(toolCallId: string, decision: ApprovalDecision): Promise<void> {
  await gatewayRequest(`/v1/dashboard/tool-calls/${encodeURIComponent(toolCallId)}/${decision}`, { method: 'POST' });
}

/** What POST /v1/dashboard/approvals/run/approve | deny did with each approval. */
export interface RunDecision {
  /** How many it approved or denied. */
  decided: number;
  /** How many it skipped: already decided, expired, or not yours to decide. */
  skipped: number;
  results: Array<{
    approvalId: string;
    outcome: 'approved' | 'denied' | 'skipped';
    error: { code: string; message: string } | null;
  }>;
}

/**
 * Approves or denies these approvals of one run (the ones on screen), each on its own: the gateway
 * decides each that is still waiting and reports the rest. Approving runs nothing here either.
 */
export async function decideRun(approvalIds: string[], decision: ApprovalDecision): Promise<RunDecision> {
  const response = await gatewayRequest<{
    decided: number;
    skipped: number;
    results: Array<{
      approval_id: string;
      outcome: 'approved' | 'denied' | 'skipped';
      error?: { code: string; message: string };
    }>;
  }>(`/v1/dashboard/approvals/run/${decision}`, {
    method: 'POST',
    body: JSON.stringify({ approval_ids: approvalIds }),
  });
  return {
    decided: response.decided,
    skipped: response.skipped,
    results: response.results.map((result) => ({
      approvalId: result.approval_id,
      outcome: result.outcome,
      error: result.error ?? null,
    })),
  };
}
