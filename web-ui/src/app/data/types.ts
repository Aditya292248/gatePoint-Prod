// Shapes the signed-in app reads. They mirror what the gateway endpoints (M3-M7) will
// return, so swapping the mock source in ./api.ts for real calls should not touch pages.

export type Decision = 'allow' | 'ask' | 'block';

export type VerbId = 'read' | 'create' | 'update' | 'send' | 'delete';

/** Icon names the app knows how to draw; see ../ui/icons.ts. */
export type IconName =
  'mail' | 'calendar' | 'hard-drive' | 'message-circle' | 'terminal' | 'users' | 'hash' | 'activity' | 'inbox';

export interface Workspace {
  name: string;
  plan: string;
}

export interface CurrentUser {
  name: string;
  firstName: string;
  role: string;
  initial: string;
}

export interface ShellData {
  workspace: Workspace;
  user: CurrentUser;
  /** Approval requests waiting for the signed-in user. */
  pendingApprovals: number;
}

// ---------- Home ----------

export type SetupStepStatus = 'done' | 'current' | 'todo';

export interface SetupStepAction {
  label: string;
  to: string;
  variant: 'primary' | 'default' | 'ghost';
  icon?: IconName | 'arrow-right';
  iconPosition?: 'start' | 'end';
}

export interface SetupStep {
  id: string;
  status: SetupStepStatus;
  title: string;
  help: string;
  /** Shown instead of an action once a step is done. */
  doneNote?: string;
  action?: SetupStepAction;
}

export interface ActivityItem {
  id: string;
  agentIcon: IconName;
  agentName: string;
  text: string;
  meta: string;
  metaTone?: Decision;
  when: string;
}

export interface WaitingItem {
  id: string;
  agentIcon: IconName;
  title: string;
  rest: string;
  meta: string;
  when: string;
}

export interface AgentSummary {
  id: string;
  name: string;
  icon: IconName;
  lastActive: string;
  requestsToday: number;
  on: boolean;
}

export interface HomeData {
  requests24h: number;
  setup: {
    title: string;
    help: string;
    steps: SetupStep[];
  };
  last24h: {
    allowed: number;
    asked: number;
    blocked: number;
    note: string;
  };
  recentTool: string;
  recent: ActivityItem[];
  waiting: WaitingItem[];
  agents: AgentSummary[];
  audit: {
    entries: number;
    lastChecked: string;
  };
}

// ---------- Permissions ----------
// The grid comes from GET /v1/dashboard/rules. The gateway stores one rule per agent and connector
// action (gmail.search_messages, gmail.forward, ...); each action belongs to one of the five verbs,
// and the page shows one cell per tool and verb. See ./api.ts for the mapping.

export interface Tool {
  /** The connector id, e.g. "gmail". */
  id: string;
  name: string;
  icon: IconName;
  /** Whether the tool is connected. Undefined when the page does not know, so no status is shown. */
  connected?: boolean;
  account?: string;
}

export interface Verb {
  id: VerbId;
  label: string;
}

export interface PermissionAgent {
  /** The agent id, or ALL_AGENTS for the row every agent falls back to. */
  id: string;
  name: string;
  sub: string;
  icon: IconName;
}

/** One connector action: what the gateway stores a rule for. */
export interface PermissionAction {
  /** e.g. "gmail.forward" */
  id: string;
  toolId: string;
  verb: VerbId;
  /** e.g. "Forward an email" */
  title: string;
  /** Top-level argument names. */
  args: string[];
  /** What a condition row may test on this action, from the gateway (derived facts, then arguments). */
  conditionFields: ConditionField[];
}

/** How a condition field compares: each kind has its own operators and value. */
export type ConditionFieldKind = 'boolean' | 'number' | 'text' | 'domains';

/** One field a condition row may test, e.g. "derived.external_recipients". */
export interface ConditionField {
  field: string;
  kind: ConditionFieldKind;
  /** How it reads in a sentence: "Subject", "Any recipient is outside my organization". */
  label: string;
  /** For a boolean field: how it reads when false. */
  falseLabel: string | null;
  /** The operators the gateway accepts for this field. */
  operators: string[];
}

/** One condition row of a rule, as the gateway's grid conditions express it. */
export interface RuleCondition {
  /** `args.<argument>` or `derived.<fact>`, e.g. "derived.external_recipients". */
  field: string;
  operator: string;
  value?: string | number | boolean | Array<string | number | boolean>;
  /** What happens to a request this condition matches. */
  decision: Decision;
}

/** The rule one agent gets for one action, as the gateway's engine decides it today. */
export interface ActionRule {
  /** What a request gets when no condition matches. */
  decision: Decision;
  /**
   * "own": this row has a rule of its own for the action. "inherited": it follows All agents (or a
   * broader policy). "none": no policy applies, so requests are blocked.
   */
  source: 'own' | 'inherited' | 'none';
  /** This row's own condition rows. */
  conditions: RuleCondition[];
  /** The All agents row's condition rows, which apply to this agent too. */
  inheritedConditions: RuleCondition[];
  /** The rule was edited as a JSON policy, so the grid shows it read-only. */
  custom: boolean;
  /** A hand-written policy outside the grid that decides this action; saving the grid does not change it. */
  overriddenBy: string | null;
  /** The policy id the grid compiles this rule into, e.g. "grid:*:gmail.forward". */
  policyId: string;
}

/** The id of the row that holds workspace defaults (the gateway's agentKey "*"). */
export const ALL_AGENTS = '*';

/** Rules by agent id, then action id. */
export type RuleSet = Record<string, Record<string, ActionRule>>;

export interface PermissionsData {
  tools: Tool[];
  verbs: Verb[];
  agents: PermissionAgent[];
  actions: PermissionAction[];
  rules: RuleSet;
  /** Whether the signed-in user may change rules (workspace admins). Everyone else sees the grid read-only. */
  canEdit: boolean;
  /**
   * The workspace's verified domains: what "outside my organization" means to the gateway. Empty
   * means every recipient counts as outside.
   */
  organizationDomains: string[];
}

/** One hand-written policy the gateway removed (DELETE /v1/dashboard/policies/:policyId). */
export interface RemovedPolicy {
  policyId: string;
  /** For a custom grid rule: the cell the gateway set to Block in its place. Null when it simply stopped applying. */
  replacedBy: { agentId: string; actionId: string } | null;
}

/** What to save for one action: its decision and its own condition rows. */
export interface ActionRuleUpdate {
  actionId: string;
  decision: Decision;
  conditions: RuleCondition[];
}

/** One kind of change a preview found: `count` requests to an action that went `from` one decision and would now get `to`. */
export interface PreviewChange {
  actionId: string;
  from: Decision;
  to: Decision;
  count: number;
}

/** A recent request the edited rule would have decided differently. */
export interface PreviewCall {
  id: string;
  actionId: string;
  agentName: string;
  /** ISO time the request was made. */
  at: string;
  /** One safe line from the request's derived facts: no message text, no addresses. */
  summary: string;
  then: Decision;
  now: Decision;
}

/** How an edited cell would have decided its action's recent requests (POST /v1/dashboard/rules/:agentKey/:actionId/preview). */
export interface RulePreview {
  /** Requests re-decided, across the cell's actions. */
  evaluated: number;
  /** Requests left out because no copy of what the rules saw was stored. */
  skipped: number;
  /** Requests whose result would stay the same. */
  unchanged: number;
  changes: PreviewChange[];
  /** The requests that would change, newest first. */
  calls: PreviewCall[];
  /** What a preview cannot tell, in the gateway's words. */
  limits: string[];
}

// ---------- Approvals ----------

/** expired: nobody answered before the approval ran out, so the call never ran. */
export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export type ApprovalDecision = 'approve' | 'deny';

export interface ApprovalFlag {
  /** 'external_recipient' today; open-ended so a new flag from the gateway still shows. */
  code: string;
  label: string;
}

/** One held "Ask me" call, as the inbox shows it. */
export interface ApprovalItem {
  id: string;
  toolCallId: string;
  status: ApprovalStatus;
  actionId: string;
  actionTitle: string;
  agentName: string;
  /** The person the agent acts for, and the mailbox it uses. */
  userEmail: string | null;
  mailbox: string | null;
  /** One sentence written by the gateway from the call's arguments, e.g. Forward message "x" to y. */
  summary: string;
  flags: ApprovalFlag[];
  /** Why it is waiting: the matched rule's reason. */
  reason: string | null;
  createdAt: string;
  expiresAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  decidedVia: 'dashboard' | 'slack' | 'system' | null;
  /** The call's own status, lowercased (approval_pending, succeeded, denied, ...). */
  outcome: string;
}

export interface ApprovalsList {
  /** REVIEWER or ADMIN: may approve and deny. */
  canDecide: boolean;
  pendingCount: number;
  approvals: ApprovalItem[];
}

export interface ApprovalDetail {
  canDecide: boolean;
  approval: ApprovalItem & {
    /** The call's arguments without email text or attachment content. */
    args: unknown;
    argsHash: string | null;
    derived: Record<string, unknown>;
  };
}
