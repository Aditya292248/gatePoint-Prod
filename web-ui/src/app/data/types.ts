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

export interface Tool {
  id: string;
  name: string;
  icon: IconName;
  connected: boolean;
  account?: string;
}

export interface Verb {
  id: VerbId;
  label: string;
}

export interface PermissionAgent {
  id: string;
  name: string;
  sub: string;
  icon: IconName;
  /** Person who approves this agent's requests by default. */
  owner: string;
}

/** `${toolId}.${verbId}` */
export type RuleKey = string;

/** Who answers "Ask me" requests: the agent's owner, or any workspace admin. */
export type Approver = 'owner' | 'admins';

export interface Rule {
  decision: Decision;
  conditions?: string[];
  /** Defaults to the agent's owner. */
  approver?: Approver;
  /** Message the agent gets when blocked or denied. Defaults to PermissionsData.feedback for the verb. */
  feedback?: string;
  /** Short note shown in the grid cell. */
  short?: string;
  /** Full sentence shown in the tooltip and the drawer. */
  long?: string;
}

/** The id of the row that holds workspace defaults. */
export const ALL_AGENTS = 'all';

/** Rules by agent id, then rule key. Agents without a rule follow `ALL_AGENTS`. */
export type RuleSet = Record<string, Record<RuleKey, Rule>>;

/** Condition text: plain strings, plus editable values drawn as chips. */
export type ConditionText = Array<string | { chip: string }>;

export interface ConditionOption {
  id: string;
  text: ConditionText;
  help?: string;
}

export interface PermissionsData {
  tools: Tool[];
  verbs: Verb[];
  agents: PermissionAgent[];
  rules: RuleSet;
  /** What an agent does for each rule key, e.g. "send, reply and forward email". */
  phrases: Record<RuleKey, string>;
  conditions: Record<VerbId, ConditionOption[]>;
  /** Default message the agent gets when a request is blocked or denied. */
  feedback: Record<VerbId, string>;
  /** Short summary cards above the grid. */
  summary: Array<{ decision: Decision; title: string; body: string }>;
}

export interface RulePreview {
  total: number;
  allow: number;
  ask: number;
  block: number;
}
