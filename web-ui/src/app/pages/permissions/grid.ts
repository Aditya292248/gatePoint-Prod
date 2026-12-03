// The Permissions overview's model: one agent (or the workspace default) at a time, one row per
// connector, one cell per verb. What the gateway stores does not change: every action still has
// ALLOW, ASK or BLOCK plus condition rows, per agent key. The page only shows them as checkboxes:
//   unticked            = BLOCK
//   ticked              = ALLOW
//   ticked + Ask first  = ASK
// A verb cell rolls up the actions under it; clicking it sets all of them, keeping each action's
// conditions. Every save goes to exactly one row (ALL_AGENTS "*" or one agent) in one request.
import {
  ALL_AGENTS,
  type ActionRule,
  type Decision,
  type PermissionAction,
  type PermissionsData,
  type RuleChange,
  type RuleCondition,
  type RuleSet,
  type Tool,
  type VerbId,
} from '../../data/types';
import { inSentence } from '../../../pages/connect/consentCopy';
import {
  applyUpdates,
  conditionPhrase,
  conditionSentence,
  fieldOf,
  fitsField,
  looserThan,
  resolveCell,
  ruleOf,
  sameCondition,
  type ResolvedCell,
} from './rules';

/** The gateway keeps at most this many condition rows per rule. */
export const MAX_CONDITIONS = 25;

// ---------- Checkbox model ----------

export type ActionState = 'off' | 'allow' | 'ask';

export const stateOf = (decision: Decision): ActionState => (decision === 'block' ? 'off' : decision);

/** The decision a checkbox and an Ask first switch stand for. */
export const decisionOf = (ticked: boolean, askFirst: boolean): Decision =>
  !ticked ? 'block' : askFirst ? 'ask' : 'allow';

/** Deleting can't be undone, so ticking one of these always asks the admin to confirm first. */
export const isDeleteTier = (action: Pick<PermissionAction, 'verb' | 'riskTier'>) =>
  action.verb === 'delete' || action.riskTier === 'DESTRUCTIVE';

/** Send / Share reaches people outside Gatepoint, so turning Ask first off asks the admin to confirm. */
export const isSendShare = (action: Pick<PermissionAction, 'verb'>) => action.verb === 'send';

/** What ticking an action gives it: Ask first for send/share and delete-tier actions, Allow for the rest. */
export const tickDecision = (action: PermissionAction): Decision =>
  isDeleteTier(action) || isSendShare(action) ? 'ask' : 'allow';

// ---------- Verb cells ----------

export type RollUp = 'none' | 'off' | 'allow' | 'ask' | 'mixed';

export interface VerbCell extends ResolvedCell {
  verb: VerbId;
  toolId: string;
  /** "none" when the connector has no action for this verb. */
  rollUp: RollUp;
  /** Every action is ticked (Allow or Ask first), even when they differ. */
  allTicked: boolean;
  /**
   * For an agent: "all" when every action follows the workspace default, "some" when some do,
   * "none" when the agent has its own rule for every one. Always "none" on the workspace default.
   */
  inherits: 'all' | 'some' | 'none';
}

export function verbCell(
  data: Pick<PermissionsData, 'actions'>,
  rules: RuleSet,
  agentId: string,
  toolId: string,
  verb: VerbId,
): VerbCell {
  const cell = resolveCell(data, rules, agentId, toolId, verb);
  const states = new Set(cell.perAction.map((rule) => stateOf(rule.decision)));
  const rollUp: RollUp = cell.actions.length === 0 ? 'none' : states.size > 1 ? 'mixed' : [...states][0];
  const inheritedCount = cell.perAction.filter((rule) => rule.source !== 'own').length;
  return {
    ...cell,
    verb,
    toolId,
    rollUp,
    allTicked: cell.actions.length > 0 && !states.has('off'),
    inherits:
      agentId === ALL_AGENTS || inheritedCount === 0
        ? 'none'
        : inheritedCount === cell.perAction.length
          ? 'all'
          : 'some',
  };
}

export const ROLL_UP_LABEL: Record<RollUp, string> = {
  none: 'No actions',
  off: 'Off',
  allow: 'Allowed',
  ask: 'Ask first',
  mixed: 'Mixed',
};

// ---------- Changes and their warnings ----------

/** One action a change touches, as the confirmation lists it. */
export interface AffectedAction {
  actionId: string;
  title: string;
  /** null: the agent follows the workspace default for it (before), or will again (after). */
  from: Decision | null;
  to: Decision | null;
  /** The action's own conditions that stay on it. */
  keptConditions: number;
}

/**
 * Changes to save for one row, what the admin should confirm first (empty: save right away), and
 * every action the changes touch, so a change to several actions at once names each one.
 */
export interface ChangePlan {
  changes: RuleChange[];
  warnings: string[];
  affected: AffectedAction[];
}

/** A plan that changes more than one action: the page always confirms it, listing each one. */
export const isBulk = (plan: Pick<ChangePlan, 'changes'>) => plan.changes.length > 1;

/** "Search email: Off → Allowed, keeps 1 condition", for the confirmation's list. */
export function affectedSentence(row: AffectedAction): string {
  const state = (decision: Decision | null) =>
    decision === null ? 'workspace default' : ROLL_UP_LABEL[stateOf(decision)];
  const kept =
    row.keptConditions === 0
      ? ''
      : `, keeps ${row.keptConditions} ${row.keptConditions === 1 ? 'condition' : 'conditions'}`;
  return `${row.title}: ${state(row.from)} → ${state(row.to)}${kept}`;
}

function affectedOf(action: PermissionAction, rule: ActionRule, change: RuleChange): AffectedAction {
  const owned = rule.source === 'own';
  const base = { actionId: action.id, title: action.title, from: owned ? rule.decision : null };
  if ('reset' in change) return { ...base, to: null, keptConditions: 0 };
  const kept = owned
    ? change.conditions.filter((condition) => rule.conditions.some((c) => sameCondition(c, condition))).length
    : 0;
  return { ...base, to: change.decision, keptConditions: kept };
}

/** What the scope is called in labels: "Workspace default" or the agent's name. */
export const scopeName = (data: Pick<PermissionsData, 'agents'>, agentId: string) =>
  agentId === ALL_AGENTS
    ? 'Workspace default'
    : (data.agents.find((agent) => agent.id === agentId)?.name ?? 'This agent');

/** "Claude", or the workspace default's agents. */
export const whoOf = (data: Pick<PermissionsData, 'agents'>, agentId: string) =>
  agentId === ALL_AGENTS
    ? 'Every agent that follows the workspace default'
    : (data.agents.find((agent) => agent.id === agentId)?.name ?? 'This agent');

const sameConditions = (a: readonly RuleCondition[], b: readonly RuleCondition[]) =>
  a.length === b.length && a.every((condition, i) => sameCondition(condition, b[i]));

/**
 * One action set to `target`, keeping its own conditions. A condition looser than the target (an
 * "Ask for approval when ..." on an action that is now off) would let matching requests through, so
 * it is dropped, and the caller must say so. Null when nothing changes.
 */
function planAction(
  rule: ActionRule,
  action: PermissionAction,
  target: Decision,
  force = false,
): { change: RuleChange | null; dropped: RuleCondition[] } {
  const own = rule.source === 'own' ? rule.conditions : [];
  const dropped = looserThan(own, target);
  const kept = own.filter((condition) => !dropped.some((d) => sameCondition(d, condition)));
  const unchanged = rule.source === 'own' && rule.decision === target && sameConditions(kept, rule.conditions);
  return {
    change: unchanged && !force ? null : { actionId: action.id, decision: target, conditions: kept },
    dropped,
  };
}

/** The one-sentence consequence of a risky change, or null when it is not risky. */
export function riskSentence(
  data: Pick<PermissionsData, 'agents'>,
  agentId: string,
  action: PermissionAction,
  from: Decision,
  to: Decision,
): string | null {
  const who = whoOf(data, agentId);
  const what = inSentence(action.title);
  if (isDeleteTier(action) && from === 'block' && to !== 'block') {
    return to === 'ask'
      ? `${who} will be able to ${what} once you approve each request. Deleting can't be undone.`
      : `${who} will be able to ${what} without asking anyone. Deleting can't be undone.`;
  }
  if (isSendShare(action) && from === 'ask' && to === 'allow') {
    return `${who} will ${what} without asking you first.`;
  }
  return null;
}

const droppedSentence = (action: PermissionAction, condition: RuleCondition) =>
  `Removes the condition “${conditionSentence(condition, fieldOf([action], condition))}” from ${inSentence(action.title)}, since it would let some requests through.`;

/** Conditions on the workspace default that still give some of this agent's requests a looser result. */
function inheritedLooser(
  data: Pick<PermissionsData, 'agents'>,
  agentId: string,
  action: PermissionAction,
  rule: ActionRule,
  target: Decision,
): string[] {
  if (agentId === ALL_AGENTS) return [];
  return looserThan(rule.inheritedConditions, target).map(
    (condition) =>
      `The workspace default's condition “${conditionSentence(condition, fieldOf([action], condition))}” still applies to ${whoOf(data, agentId)} for ${inSentence(action.title)}.`,
  );
}

/**
 * Clicking a verb cell: when every action is ticked, untick them all (Off); otherwise tick the
 * unticked ones (Ask first for send/share and delete-tier actions, Allow for the rest) and keep
 * the ones already ticked as they are. Each action keeps its conditions unless one would loosen
 * the new rule, which the admin confirms. A mixed cell always asks first.
 */
export function planVerbToggle(
  data: Pick<PermissionsData, 'agents' | 'tools' | 'verbs'>,
  agentId: string,
  cell: VerbCell,
): ChangePlan {
  const changes: RuleChange[] = [];
  const warnings: string[] = [];
  const affected: AffectedAction[] = [];
  const untick = cell.allTicked;
  if (cell.rollUp === 'mixed') {
    const tool = data.tools.find((t) => t.id === cell.toolId);
    const verb = data.verbs.find((v) => v.id === cell.verb);
    const now = cell.actions
      .map((action, i) => `${action.title}: ${ROLL_UP_LABEL[stateOf(cell.perAction[i].decision)]}`)
      .join(', ');
    warnings.push(
      `${tool?.name ?? cell.toolId} · ${verb?.label ?? cell.verb} is set differently per action (${now}). ` +
        (untick ? `This turns all ${cell.actions.length} off.` : `This turns on the ones that are off.`),
    );
  }
  cell.actions.forEach((action, i) => {
    const rule = cell.perAction[i];
    if (rule.custom) return;
    const target = untick ? 'block' : rule.decision === 'block' ? tickDecision(action) : rule.decision;
    // An agent following the default gets a rule of its own, even where the decision is the same.
    const { change, dropped } = planAction(rule, action, target, agentId !== ALL_AGENTS && rule.source !== 'own');
    if (!change) return;
    changes.push(change);
    affected.push(affectedOf(action, rule, change));
    warnings.push(...dropped.map((condition) => droppedSentence(action, condition)));
    if (untick) warnings.push(...inheritedLooser(data, agentId, action, rule, target));
    const risk = riskSentence(data, agentId, action, rule.decision, target);
    if (risk) warnings.push(risk);
  });
  return { changes, warnings, affected };
}

/** Resetting an agent's actions to the workspace default. Their own conditions go with them, so the admin confirms that. */
export function planReset(
  data: Pick<PermissionsData, 'actions' | 'agents'>,
  rules: RuleSet,
  agentId: string,
  actions: readonly PermissionAction[],
): ChangePlan {
  if (agentId === ALL_AGENTS) return { changes: [], warnings: [], affected: [] };
  const changes: RuleChange[] = [];
  const warnings: string[] = [];
  const affected: AffectedAction[] = [];
  for (const action of actions) {
    const rule = ruleOf(rules, agentId, action.id);
    if (rule.source !== 'own' || rule.custom) continue;
    const change: RuleChange = { actionId: action.id, reset: true };
    changes.push(change);
    affected.push(affectedOf(action, rule, change));
    for (const condition of rule.conditions) {
      warnings.push(
        `Removes ${whoOf(data, agentId)}'s own condition “${conditionSentence(condition, fieldOf([action], condition))}” from ${inSentence(action.title)}.`,
      );
    }
  }
  return { changes, warnings, affected };
}

// ---------- Presets ----------

export type PresetId = 'read-only' | 'assistant' | 'full-approvals';

export const PRESETS: Array<{ id: PresetId; label: string; description: string; decisions: Record<VerbId, Decision> }> =
  [
    {
      id: 'read-only',
      label: 'Read-only',
      description: 'Read is on. Create, Update, Send / Share and Delete are off.',
      decisions: { read: 'allow', create: 'block', update: 'block', send: 'block', delete: 'block' },
    },
    {
      id: 'assistant',
      label: 'Assistant',
      description: 'Read and Create are on. Update and Send / Share ask first. Delete is off.',
      decisions: { read: 'allow', create: 'allow', update: 'ask', send: 'ask', delete: 'block' },
    },
    {
      id: 'full-approvals',
      label: 'Full with approvals',
      description: 'Read is on. Everything else, Delete included, asks first.',
      decisions: { read: 'allow', create: 'ask', update: 'ask', send: 'ask', delete: 'ask' },
    },
  ];

/** The preset this row matches (by decision; conditions aside), or "custom". */
export function currentPreset(
  data: Pick<PermissionsData, 'actions'>,
  rules: RuleSet,
  agentId: string,
): PresetId | 'custom' {
  const actions = data.actions.filter((action) => !ruleOf(rules, agentId, action.id).custom);
  if (!actions.length) return 'custom';
  const match = PRESETS.find((preset) =>
    actions.every((action) => ruleOf(rules, agentId, action.id).decision === preset.decisions[action.verb]),
  );
  return match?.id ?? 'custom';
}

/**
 * A preset for the whole row, as one batch. On an agent every action gets a rule of its own (the
 * preset then describes the agent fully, whatever the default does later). Custom (JSON) rules are
 * left alone, and conditions follow the same rules as a verb cell.
 */
export function planPreset(
  data: Pick<PermissionsData, 'actions' | 'agents' | 'tools'>,
  rules: RuleSet,
  agentId: string,
  presetId: PresetId,
): ChangePlan {
  const preset = PRESETS.find((p) => p.id === presetId)!;
  const changes: RuleChange[] = [];
  const warnings: string[] = [`${whoOf(data, agentId)}: ${preset.description}`];
  const affected: AffectedAction[] = [];
  const skipped: string[] = [];
  for (const action of data.actions) {
    const rule = ruleOf(rules, agentId, action.id);
    if (rule.custom) {
      skipped.push(action.title);
      continue;
    }
    const target = preset.decisions[action.verb];
    const { change, dropped } = planAction(rule, action, target, agentId !== ALL_AGENTS && rule.source !== 'own');
    if (!change) continue;
    changes.push(change);
    affected.push(affectedOf(action, rule, change));
    warnings.push(...dropped.map((condition) => droppedSentence(action, condition)));
    warnings.push(...inheritedLooser(data, agentId, action, rule, target));
    const risk = riskSentence(data, agentId, action, rule.decision, target);
    if (risk) warnings.push(risk);
  }
  if (skipped.length) {
    warnings.push(`Leaves ${skipped.join(', ')} as they are: they are custom JSON policies this page can't change.`);
  }
  return { changes, warnings, affected };
}

// ---------- The side panel's draft ----------

/** One action as the panel edits it. `own` false: the agent follows the workspace default for it. */
export interface DraftAction {
  decision: Decision;
  conditions: RuleCondition[];
  own: boolean;
}

export function draftOf(rules: RuleSet, agentId: string, action: PermissionAction): DraftAction {
  const rule = ruleOf(rules, agentId, action.id);
  const own = agentId === ALL_AGENTS || rule.source === 'own';
  return { decision: rule.decision, conditions: own ? [...rule.conditions] : [], own };
}

/** The draft of an action reset to the workspace default: what the agent gets once its rule is gone. */
export function defaultDraft(rules: RuleSet, action: PermissionAction): DraftAction {
  return { decision: ruleOf(rules, ALL_AGENTS, action.id).decision, conditions: [], own: false };
}

/** What saving the panel's drafts would send for this row: only the actions that changed. */
export function draftChanges(
  rules: RuleSet,
  agentId: string,
  actions: readonly PermissionAction[],
  drafts: Readonly<Record<string, DraftAction>>,
): RuleChange[] {
  const changes: RuleChange[] = [];
  for (const action of actions) {
    const rule = ruleOf(rules, agentId, action.id);
    const draft = drafts[action.id];
    if (!draft || rule.custom) continue;
    if (!draft.own) {
      if (agentId !== ALL_AGENTS && rule.source === 'own') changes.push({ actionId: action.id, reset: true });
      continue;
    }
    const same =
      rule.source === 'own' && rule.decision === draft.decision && sameConditions(rule.conditions, draft.conditions);
    if (!same) changes.push({ actionId: action.id, decision: draft.decision, conditions: draft.conditions });
  }
  return changes;
}

/** The rules as they will look once these changes are saved, shown until the gateway answers. */
export const applyChanges = (rules: RuleSet, agentId: string, changes: readonly RuleChange[]): RuleSet =>
  applyUpdates(
    rules,
    agentId,
    changes.map((change) =>
      'reset' in change ? { actionId: change.actionId, decision: null, conditions: [] } : change,
    ),
  );

// ---------- Copying a condition to other actions ----------

/** Whether an action can take a copied condition, and if not, why. */
export type CopyStatus = 'ready' | 'has-it' | 'no-field' | 'custom' | 'full';

export interface CopyTarget {
  action: PermissionAction;
  status: CopyStatus;
  /** The action's own conditions, which all stay on it alongside the copy. */
  keeps: number;
}

/**
 * The connector's other actions, each with whether `condition` (written on `sourceId`) can be copied
 * to it. Only an action with the same fact, compared the same way, can take it: "Only these repos"
 * from github.get_file is never offered to github.search_issues, which names no single repository.
 * Nothing is copied here; the admin picks from the ready ones.
 */
export function copyTargets(
  rules: RuleSet,
  agentId: string,
  actions: readonly PermissionAction[],
  drafts: Readonly<Record<string, DraftAction>>,
  sourceId: string,
  condition: RuleCondition,
): CopyTarget[] {
  return actions
    .filter((action) => action.id !== sourceId)
    .map((action) => {
      const own = drafts[action.id]?.conditions ?? [];
      const field = action.conditionFields.find((f) => f.field === condition.field);
      const status: CopyStatus = ruleOf(rules, agentId, action.id).custom
        ? 'custom'
        : !fitsField(condition, field)
          ? 'no-field'
          : own.some((c) => sameCondition(c, condition))
            ? 'has-it'
            : own.length >= MAX_CONDITIONS
              ? 'full'
              : 'ready';
      return { action, status, keeps: own.length };
    });
}

/**
 * The drafts once `condition` is added to each of `targetIds`. Each keeps its decision and every
 * condition it already had; an action that is not ready (no such fact, for one) is never changed,
 * even when named.
 */
export function copyCondition(
  drafts: Readonly<Record<string, DraftAction>>,
  targets: readonly CopyTarget[],
  targetIds: readonly string[],
  condition: RuleCondition,
): Record<string, DraftAction> {
  const next = { ...drafts };
  for (const target of targets) {
    if (target.status !== 'ready' || !targetIds.includes(target.action.id)) continue;
    const draft = drafts[target.action.id];
    next[target.action.id] = { ...draft, own: true, conditions: [...draft.conditions, condition] };
  }
  return next;
}

// ---------- Filters ----------

/** On an agent: it has a rule of its own for some action. On the workspace default: some action differs from the built-in default. */
export function toolChanged(data: Pick<PermissionsData, 'actions'>, rules: RuleSet, agentId: string, toolId: string) {
  return data.actions
    .filter((action) => action.toolId === toolId)
    .some((action) => {
      const rule = ruleOf(rules, agentId, action.id);
      if (rule.custom) return true;
      return agentId === ALL_AGENTS
        ? rule.decision !== action.defaultDecision || rule.conditions.length > 0
        : rule.source === 'own';
    });
}

export function toolMatches(data: Pick<PermissionsData, 'actions'>, tool: Tool, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (tool.name.toLowerCase().includes(q) || tool.id.toLowerCase().includes(q)) return true;
  return data.actions.some((action) => action.toolId === tool.id && action.title.toLowerCase().includes(q));
}

// ---------- Plain-English summary ----------

const ANYTHING: Record<VerbId, string> = {
  read: 'read anything',
  create: 'create anything',
  update: 'change anything',
  send: 'send or share anything',
  delete: 'delete anything',
};

const MAX_LISTED = 6;

const joinAnd = (items: string[]) => {
  const shown =
    items.length > MAX_LISTED ? [...items.slice(0, MAX_LISTED - 1), `${items.length - MAX_LISTED + 1} more`] : items;
  return shown.length <= 1 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
};

/**
 * One sentence about what an agent may do, in the consent screen's words ("Can …", "Will ask you
 * before it can …", "Can't …"), e.g. "Claude can search email and read an email, will ask you
 * before it can forward an email when any recipient is outside my organization, and can't delete
 * anything." Built from every connector, not only the ones the filters show.
 */
export function agentSummary(
  data: Pick<PermissionsData, 'actions' | 'agents'>,
  rules: RuleSet,
  agentId: string,
): string {
  const can: string[] = [];
  const ask: string[] = [];
  const cant: string[] = [];
  const blockedByVerb = new Map<VerbId, string[]>();
  for (const action of data.actions) {
    const rule = ruleOf(rules, agentId, action.id);
    const what = inSentence(action.title);
    const conditions = [...rule.conditions, ...(agentId === ALL_AGENTS ? [] : rule.inheritedConditions)];
    const when = (condition: RuleCondition) =>
      `${what} when ${conditionPhrase(condition, fieldOf([action], condition))}`;
    if (rule.decision === 'allow') can.push(what);
    else if (rule.decision === 'ask') ask.push(what);
    else blockedByVerb.set(action.verb, [...(blockedByVerb.get(action.verb) ?? []), what]);
    for (const condition of conditions) {
      if (condition.decision === rule.decision) continue;
      if (condition.decision === 'ask') ask.push(when(condition));
      else if (condition.decision === 'block') cant.push(when(condition));
      else can.push(`${when(condition)} without asking`);
    }
  }
  const subject = agentId === ALL_AGENTS ? 'By default, an agent' : whoOf(data, agentId);
  if (!data.actions.length) return `${subject} has no tools to use yet.`;
  if (!can.length && !ask.length && !cant.length) return `${subject} can't do anything.`;

  // A verb whose every action is off reads as "can't delete anything" rather than a list.
  const blocked: string[] = [];
  for (const verb of ['read', 'create', 'update', 'send', 'delete'] as const) {
    const titles = blockedByVerb.get(verb) ?? [];
    const total = data.actions.filter((action) => action.verb === verb).length;
    blocked.push(...(titles.length && titles.length === total ? [ANYTHING[verb]] : titles));
  }
  cant.unshift(...blocked);

  const parts = [
    can.length ? `can ${joinAnd(can)}` : null,
    ask.length ? `will ask you before it can ${joinAnd(ask)}` : null,
    cant.length ? `can't ${joinAnd(cant)}` : null,
  ].filter((part): part is string => Boolean(part));
  const sentence =
    parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
  return `${subject} ${sentence}.`;
}
