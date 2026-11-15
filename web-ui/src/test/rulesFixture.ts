// A GET /v1/dashboard/rules answer for the Permissions page tests, in the gateway's wire format:
// the All agents row with the risk-tier defaults, ChatGPT with its own forward rule (with a
// condition), and OpenClaw, whose draft rule was edited as JSON (custom).
import type { RulesResponse } from '../app/data/api';

type WireCell = RulesResponse['cells'][number];

const ACTIONS: RulesResponse['actions'] = [
  {
    id: 'gmail.search_messages',
    connector_id: 'gmail',
    verb: 'read',
    title: 'Search email',
    risk_tier: 'READ',
    default_effect: 'ALLOW',
    args: ['query', 'maxResults', 'pageToken'],
  },
  {
    id: 'gmail.get_message',
    connector_id: 'gmail',
    verb: 'read',
    title: 'Read an email',
    risk_tier: 'READ',
    default_effect: 'ALLOW',
    args: ['messageId'],
  },
  {
    id: 'gmail.create_draft',
    connector_id: 'gmail',
    verb: 'create',
    title: 'Create a draft',
    risk_tier: 'WRITE',
    default_effect: 'ASK',
    args: ['to', 'cc', 'bcc', 'subject', 'body', 'attachments'],
  },
  {
    id: 'gmail.forward',
    connector_id: 'gmail',
    verb: 'send',
    title: 'Forward an email',
    risk_tier: 'WRITE',
    default_effect: 'ASK',
    args: ['messageId', 'to', 'cc', 'bcc', 'note'],
  },
];

export const CHATGPT = 'agent-chatgpt';
export const OPENCLAW = 'agent-openclaw';

export const EXTERNAL_ASK = {
  field: 'derived.external_recipients',
  operator: 'equals',
  value: true,
  effect: 'ASK' as const,
};

const cell = (agentKey: string, actionId: string, overrides: Partial<WireCell> = {}): WireCell => ({
  agent_key: agentKey,
  action_id: actionId,
  effect: 'ALLOW',
  source: agentKey === '*' ? 'cell' : 'inherited',
  decided_by: `grid:*:${actionId}`,
  overridden_by: null,
  conditions: [],
  inherited_conditions: [],
  custom: false,
  policy_missing: false,
  policy_id: `grid:${agentKey}:${actionId}`,
  policy_version: agentKey === '*' ? 1 : null,
  updated_by_user_id: agentKey === '*' ? 'system' : null,
  updated_at: null,
  ...overrides,
});

const DEFAULTS: Record<string, WireCell['effect']> = {
  'gmail.search_messages': 'ALLOW',
  'gmail.get_message': 'ALLOW',
  'gmail.create_draft': 'ASK',
  'gmail.forward': 'ASK',
};

/** A fresh copy of the sample grid; `overrides` replaces cells by agent and action. */
export function rulesResponse(
  options: { canEdit?: boolean; cells?: Record<string, Partial<WireCell>> } = {},
): RulesResponse {
  const cells: WireCell[] = [];
  for (const action of ACTIONS) {
    for (const agentKey of ['*', CHATGPT, OPENCLAW]) {
      const base = cell(agentKey, action.id, { effect: DEFAULTS[action.id] });
      cells.push({
        ...base,
        ...SAMPLE_CELLS[`${agentKey} ${action.id}`],
        ...options.cells?.[`${agentKey} ${action.id}`],
      });
    }
  }
  return {
    can_edit: options.canEdit ?? true,
    connectors: [{ id: 'gmail', name: 'Gmail' }],
    agents: [
      { key: '*', name: 'All agents', kind: null },
      { key: CHATGPT, name: 'ChatGPT · Priya', kind: 'MCP_CLIENT' },
      { key: OPENCLAW, name: 'OpenClaw · Sam', kind: 'SDK' },
    ],
    actions: structuredClone(ACTIONS),
    cells,
  };
}

const SAMPLE_CELLS: Record<string, Partial<WireCell>> = {
  [`${CHATGPT} gmail.forward`]: {
    effect: 'ALLOW',
    source: 'cell',
    decided_by: `grid:${CHATGPT}:gmail.forward`,
    conditions: [EXTERNAL_ASK],
    policy_version: 1,
  },
  [`${OPENCLAW} gmail.create_draft`]: {
    effect: 'BLOCK',
    source: 'cell',
    decided_by: `grid:${OPENCLAW}:gmail.create_draft`,
    custom: true,
    policy_version: 3,
  },
};
