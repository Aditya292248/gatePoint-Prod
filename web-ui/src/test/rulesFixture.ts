// A GET /v1/dashboard/rules answer for the Permissions page tests, in the gateway's wire format:
// the All agents row with the risk-tier defaults, ChatGPT with its own forward rule (with a
// condition), and OpenClaw, whose draft rule was edited as JSON (custom).
import type { RulesResponse } from '../app/data/api';

type WireCell = RulesResponse['cells'][number];

type WireField = RulesResponse['actions'][number]['condition_fields'][number];

const RECIPIENT_FIELDS: WireField[] = [
  {
    field: 'derived.external_recipients',
    kind: 'boolean',
    label: 'Any recipient is outside my organization',
    false_label: 'Every recipient is in my organization',
    operators: ['equals'],
  },
  {
    field: 'derived.recipient_domains',
    kind: 'domains',
    label: 'Recipient domains',
    false_label: null,
    operators: ['any_domain_not_in', 'any_domain_in'],
  },
  {
    field: 'derived.recipient_count',
    kind: 'number',
    label: 'Number of recipients',
    false_label: null,
    operators: ['greater_than', 'greater_than_or_equal', 'less_than', 'less_than_or_equal', 'equals'],
  },
];

const textField = (name: string, label: string): WireField => ({
  field: `args.${name}`,
  kind: 'text',
  label,
  false_label: null,
  operators: ['contains', 'contains_any', 'equals', 'prefix', 'suffix'],
});

const ACTIONS: RulesResponse['actions'] = [
  {
    id: 'gmail.search_messages',
    connector_id: 'gmail',
    verb: 'read',
    title: 'Search email',
    risk_tier: 'READ',
    default_effect: 'ALLOW',
    args: ['query', 'maxResults', 'pageToken'],
    condition_fields: [textField('query', 'Search text')],
  },
  {
    id: 'gmail.get_message',
    connector_id: 'gmail',
    verb: 'read',
    title: 'Read an email',
    risk_tier: 'READ',
    default_effect: 'ALLOW',
    args: ['messageId'],
    condition_fields: [],
  },
  {
    id: 'gmail.create_draft',
    connector_id: 'gmail',
    verb: 'create',
    title: 'Create a draft',
    risk_tier: 'WRITE',
    default_effect: 'ASK',
    args: ['to', 'cc', 'bcc', 'subject', 'body', 'attachments'],
    condition_fields: [
      ...RECIPIENT_FIELDS,
      {
        field: 'derived.has_attachments',
        kind: 'boolean',
        label: 'It has attachments',
        false_label: 'It has no attachments',
        operators: ['equals'],
      },
      {
        field: 'derived.attachment_count',
        kind: 'number',
        label: 'Number of attachments',
        false_label: null,
        operators: ['greater_than', 'greater_than_or_equal', 'less_than', 'less_than_or_equal', 'equals'],
      },
      textField('subject', 'Subject'),
      textField('body', 'Body'),
    ],
  },
  {
    id: 'gmail.forward',
    connector_id: 'gmail',
    verb: 'send',
    title: 'Forward an email',
    risk_tier: 'WRITE',
    default_effect: 'ASK',
    args: ['messageId', 'to', 'cc', 'bcc', 'note'],
    condition_fields: [...RECIPIENT_FIELDS, textField('note', 'Note')],
  },
];

/** GitHub, for tests that need more than one connector (rulesResponse({ withGithub: true })). */
const GITHUB_ACTIONS: RulesResponse['actions'] = [
  {
    id: 'github.list_repos',
    connector_id: 'github',
    verb: 'read',
    title: 'List repositories',
    risk_tier: 'READ',
    default_effect: 'ALLOW',
    args: [],
    condition_fields: [],
  },
  {
    id: 'github.open_issue',
    connector_id: 'github',
    verb: 'create',
    title: 'Open an issue',
    risk_tier: 'WRITE',
    default_effect: 'ASK',
    args: ['repo', 'title', 'body'],
    condition_fields: [textField('title', 'Title')],
  },
  {
    id: 'github.commit_file',
    connector_id: 'github',
    verb: 'send',
    title: 'Commit a file',
    risk_tier: 'WRITE',
    default_effect: 'ASK',
    args: ['repo', 'path', 'content'],
    condition_fields: [],
  },
  {
    id: 'github.delete_branch',
    connector_id: 'github',
    verb: 'delete',
    title: 'Delete a branch',
    risk_tier: 'DESTRUCTIVE',
    default_effect: 'BLOCK',
    args: ['repo', 'branch'],
    condition_fields: [],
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
  'github.list_repos': 'ALLOW',
  'github.open_issue': 'ASK',
  'github.commit_file': 'ASK',
  'github.delete_branch': 'BLOCK',
};

/** A fresh copy of the sample grid; `overrides` replaces cells by agent and action. */
export function rulesResponse(
  options: {
    canEdit?: boolean;
    organizationDomains?: string[];
    cells?: Record<string, Partial<WireCell>>;
    withGithub?: boolean;
  } = {},
): RulesResponse {
  const actions = options.withGithub ? [...ACTIONS, ...GITHUB_ACTIONS] : ACTIONS;
  const cells: WireCell[] = [];
  for (const action of actions) {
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
    organization_domains: options.organizationDomains ?? ['acme.com'],
    connectors: [
      {
        id: 'gmail',
        name: 'Gmail',
        description: 'Agents can search and read email, write drafts and forward messages.',
        verb_labels: { read: 'Read email', create: 'Create draft', send: 'Forward email' },
        connect: { provider: 'google', path: '/v1/connections/google/start', available: true },
      },
      ...(options.withGithub
        ? [
            {
              id: 'github',
              name: 'GitHub',
              description: 'Agents can read repositories, open issues and commit files.',
              verb_labels: { read: 'Read code', create: 'Open issues' },
              connect: null,
            },
          ]
        : []),
    ],
    agents: [
      { key: '*', name: 'All agents', kind: null },
      { key: CHATGPT, name: 'ChatGPT · Priya', kind: 'MCP_CLIENT' },
      { key: OPENCLAW, name: 'OpenClaw · Sam', kind: 'SDK' },
    ],
    actions: structuredClone(actions),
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

// ---------- GitHub as the gateway serves it, with its facts and presets ----------

const githubText = (name: string, label: string): WireField => ({ ...textField(name, label) });

const REPO_FIELDS: WireField[] = [
  {
    field: 'derived.repo',
    kind: 'text',
    label: 'Repository (owner/name)',
    false_label: null,
    format: 'repository',
    operators: ['contains', 'contains_any', 'equals', 'prefix', 'suffix', 'in', 'not_in'],
  },
];

const DEFAULT_BRANCH_FIELD: WireField = {
  field: 'derived.is_default_branch',
  kind: 'boolean',
  label: 'It targets the default branch',
  false_label: 'It targets another branch',
  operators: ['equals'],
};

type WirePreset = NonNullable<RulesResponse['actions'][number]['condition_presets']>[number];

export const ONLY_REPOS: WirePreset = {
  id: 'only_repos',
  label: 'Only these repos',
  description: 'Refuses any other repository. You can change the condition to Ask once it is added.',
  field: 'derived.repo',
  operator: 'not_in',
  value: null,
  effect: 'BLOCK',
  entry_label: 'Repositories (owner/name)',
  sentences: {
    BLOCK: 'Can only use {values}',
    ASK: 'Will ask you before using a repository other than {values}',
    ALLOW: "Won't ask before using a repository other than {values}",
  },
};

export const defaultBranchPreset = (doing: string): WirePreset => ({
  id: 'never_default_branch',
  label: 'Ask before targeting the default branch',
  description: "Holds a call that targets the repository's default branch until someone approves it.",
  field: 'derived.is_default_branch',
  operator: 'equals',
  value: true,
  effect: 'ASK',
  entry_label: null,
  sentences: {
    ASK: `Will ask you before ${doing}`,
    BLOCK: `Blocked from ${doing}`,
    ALLOW: `Won't ask before ${doing}`,
  },
});

/** The gateway's GitHub actions that the three permission scenarios use, as GET /v1/dashboard/rules serves them. */
const REAL_GITHUB_ACTIONS: RulesResponse['actions'] = [
  {
    id: 'github.list_repos',
    connector_id: 'github',
    verb: 'read',
    title: 'List repositories',
    risk_tier: 'READ',
    default_effect: 'ALLOW',
    args: [],
    condition_fields: [],
  },
  {
    id: 'github.get_file',
    connector_id: 'github',
    verb: 'read',
    title: 'Read a file',
    risk_tier: 'READ',
    default_effect: 'ALLOW',
    args: ['repo', 'path', 'ref'],
    condition_fields: [...REPO_FIELDS],
    condition_presets: [ONLY_REPOS],
  },
  {
    id: 'github.search_issues',
    connector_id: 'github',
    verb: 'read',
    title: 'Search issues',
    risk_tier: 'READ',
    default_effect: 'ALLOW',
    args: ['query'],
    condition_fields: [],
  },
  {
    id: 'github.create_issue',
    connector_id: 'github',
    verb: 'create',
    title: 'Open an issue',
    risk_tier: 'WRITE',
    default_effect: 'ASK',
    args: ['repo', 'title', 'body'],
    condition_fields: [...REPO_FIELDS, githubText('title', 'Title'), githubText('body', 'Body')],
    condition_presets: [ONLY_REPOS],
  },
  {
    id: 'github.create_pull_request',
    connector_id: 'github',
    verb: 'create',
    title: 'Open a pull request',
    risk_tier: 'WRITE',
    default_effect: 'ASK',
    args: ['repo', 'title', 'head', 'base'],
    condition_fields: [...REPO_FIELDS, DEFAULT_BRANCH_FIELD, githubText('title', 'Title')],
    condition_presets: [ONLY_REPOS, defaultBranchPreset('opening a pull request into a default branch')],
  },
];

/** The sample grid plus GitHub as the gateway serves it (real action ids, facts and presets). */
export function rulesWithGithubPresets(cells: Record<string, Partial<WireCell>> = {}): RulesResponse {
  const response = rulesResponse({ cells });
  response.actions.push(...structuredClone(REAL_GITHUB_ACTIONS));
  response.connectors.push({
    id: 'github',
    name: 'GitHub',
    description: 'Agents can read repositories, open issues and pull requests.',
    verb_labels: { read: 'Read code', create: 'Open issues' },
    connect: null,
  });
  for (const action of REAL_GITHUB_ACTIONS) {
    for (const agentKey of ['*', CHATGPT, OPENCLAW]) {
      response.cells.push({
        ...cell(agentKey, action.id, { effect: action.default_effect }),
        ...cells[`${agentKey} ${action.id}`],
      });
    }
  }
  return response;
}
