// How the page reads and writes the grid. The gateway keeps one rule per agent and action; a cell
// on this page is one tool and verb, so it stands for every action of that verb (Gmail "Read" is
// gmail.search_messages and gmail.get_message). A cell shows one decision and saving it applies
// that decision to all of its actions.
import {
  ALL_AGENTS,
  type ActionRule,
  type ActionRuleUpdate,
  type ConditionText,
  type Decision,
  type PermissionAction,
  type PermissionsData,
  type RemovedPolicy,
  type RuleCondition,
  type RuleSet,
  type VerbId,
} from '../../data/types';

/** Strictest first: what a cell shows when its actions disagree. */
const STRICTNESS: Record<Decision, number> = { block: 2, ask: 1, allow: 0 };

/** The actions behind one tool x verb cell, in the gateway's order. */
export const cellActions = (data: Pick<PermissionsData, 'actions'>, toolId: string, verb: VerbId) =>
  data.actions.filter((action) => action.toolId === toolId && action.verb === verb);

/** A rule the gateway did not send (it sends every agent x action): treat it as blocked, like the engine. */
const MISSING_RULE: ActionRule = {
  decision: 'block',
  source: 'none',
  conditions: [],
  inheritedConditions: [],
  custom: false,
  overriddenBy: null,
  policyId: '',
};

export const ruleOf = (rules: RuleSet, agentId: string, actionId: string): ActionRule =>
  rules[agentId]?.[actionId] ?? MISSING_RULE;

export interface ResolvedCell {
  actions: PermissionAction[];
  /** The rule of each action, in the same order. */
  perAction: ActionRule[];
  /** The decision shown: the actions' shared one, or the strictest when they differ. Null without actions. */
  decision: Decision | null;
  /** The actions do not all have the same decision. */
  mixed: boolean;
  /** An agent row with no rule of its own for any of these actions: it follows All agents. */
  inherit: boolean;
  /** Some action's rule was edited as JSON, so the cell is read-only. */
  custom: boolean;
  /** Hand-written policies that decide some of these actions instead of the grid. */
  overriddenBy: string[];
  /** Condition rows across the actions (own, then inherited from All agents). */
  conditionCount: number;
  /** Condition rows this row has of its own, across the actions. */
  ownConditionCount: number;
}

export function resolveCell(
  data: Pick<PermissionsData, 'actions'>,
  rules: RuleSet,
  agentId: string,
  toolId: string,
  verb: VerbId,
): ResolvedCell {
  const actions = cellActions(data, toolId, verb);
  const perAction = actions.map((action) => ruleOf(rules, agentId, action.id));
  const decisions = [...new Set(perAction.map((rule) => rule.decision))];
  const strictest = decisions.sort((a, b) => STRICTNESS[b] - STRICTNESS[a])[0] ?? null;
  const conditionKeys = new Set(
    perAction.flatMap((rule) => [...rule.conditions, ...rule.inheritedConditions].map(conditionKey)),
  );
  return {
    actions,
    perAction,
    decision: strictest,
    mixed: decisions.length > 1,
    inherit: agentId !== ALL_AGENTS && perAction.length > 0 && perAction.every((rule) => rule.source !== 'own'),
    custom: perAction.some((rule) => rule.custom),
    overriddenBy: [...new Set(perAction.flatMap((rule) => (rule.overriddenBy ? [rule.overriddenBy] : [])))],
    conditionCount: conditionKeys.size,
    ownConditionCount: perAction.reduce((n, rule) => n + rule.conditions.length, 0),
  };
}

/** What an agent does in a cell, e.g. "search email and read an email". */
export const cellPhrase = (actions: PermissionAction[], fallback: string) => {
  const titles = actions.map((action) => action.title.charAt(0).toLowerCase() + action.title.slice(1));
  if (titles.length === 0) return fallback.toLowerCase();
  if (titles.length === 1) return titles[0];
  return `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`;
};

/** One sentence describing a decision, e.g. "Asks you before it can forward an email". */
export function describeDecision(decision: Decision, phrase: string): string {
  if (decision === 'allow') return `Can ${phrase} without asking`;
  if (decision === 'ask') return `Asks you before it can ${phrase}`;
  return `Can't ${phrase}`;
}

const NEXT: Record<Decision, Decision> = { allow: 'ask', ask: 'block', block: 'allow' };

export const nextDecision = (decision: Decision) => NEXT[decision];

const conditionKey = (condition: RuleCondition) =>
  JSON.stringify([condition.field, condition.operator, condition.value ?? null, condition.decision]);

export const sameCondition = (a: RuleCondition, b: RuleCondition) => conditionKey(a) === conditionKey(b);

// ---------- Conditions ----------

/**
 * Conditions the page offers as a checkbox. Each is exactly one grid condition the gateway
 * supports today, on a fact the gateway derives itself from the request (never something the
 * agent says about itself). `actions` lists the actions that derive the fact; a preset shows only
 * on a cell whose every action does. The full condition builder comes later.
 */
export interface ConditionPreset {
  id: string;
  text: ConditionText;
  help?: string;
  /** The rule decision the preset refines: it is offered only while the cell is set to this. */
  when: Decision;
  /** Appended to the rule's sentence while the preset is on. */
  sentence: string;
  condition: RuleCondition;
  actions: readonly string[];
}

export const CONDITION_PRESETS: readonly ConditionPreset[] = [
  {
    id: 'external-ask',
    text: ['Ask me first if any recipient is outside your verified domains'],
    help: 'Recipients come from the request itself. With no verified domains, every recipient counts as outside.',
    when: 'allow',
    sentence: ', but asks you first when a recipient is outside your verified domains',
    condition: { field: 'derived.external_recipients', operator: 'equals', value: true, decision: 'ask' },
    actions: ['gmail.create_draft', 'gmail.forward'],
  },
];

export const conditionText = (text: ConditionText) =>
  text.map((part) => (typeof part === 'string' ? part : part.chip)).join('');

/** The presets a cell offers: those that fit every one of its actions. */
export const presetsFor = (actions: PermissionAction[]) =>
  actions.length ? CONDITION_PRESETS.filter((preset) => actions.every((a) => preset.actions.includes(a.id))) : [];

/** A preset is on when every action of the cell has its condition. */
export const presetOn = (preset: ConditionPreset, perAction: ActionRule[]) =>
  perAction.length > 0 &&
  perAction.every((rule) => rule.conditions.some((condition) => sameCondition(condition, preset.condition)));

const isPresetCondition = (condition: RuleCondition) =>
  CONDITION_PRESETS.some((preset) => sameCondition(preset.condition, condition));

/** Condition rows on these rules that no preset stands for (saved through the API): shown and kept as they are. */
export const otherConditions = (perAction: ActionRule[]) => {
  const seen = new Map<string, RuleCondition>();
  for (const rule of perAction) {
    for (const condition of rule.conditions) {
      if (!isPresetCondition(condition)) seen.set(conditionKey(condition), condition);
    }
  }
  return [...seen.values()];
};

/**
 * Condition rows whose effect is looser than `decision`. The engine applies a matched condition
 * from any applicable policy before the rule's own decision (which only applies when nothing
 * matched), so these make some requests pass more easily than the decision says.
 */
export const looserThan = (conditions: readonly RuleCondition[], decision: Decision) =>
  conditions.filter((condition) => STRICTNESS[condition.decision] < STRICTNESS[decision]);

/** Plain text for a condition row the page has no wording for, e.g. "derived.recipient_count greater than 10". */
export function describeCondition(condition: RuleCondition): string {
  const operator = condition.operator.replace(/_/g, ' ');
  if (condition.value === undefined) return `${condition.field} ${operator}`;
  const value = Array.isArray(condition.value) ? condition.value.join(', ') : String(condition.value);
  return `${condition.field} ${operator} ${value}`;
}

/**
 * The saves for a cell: every action gets `decision`. Each action keeps the condition rows no
 * preset stands for, except those in `removed`, and gets the presets that are on (presets only
 * apply with their `when` decision, so other decisions drop them).
 */
export function cellUpdates(
  cell: Pick<ResolvedCell, 'actions' | 'perAction'>,
  decision: Decision,
  presetIds: readonly string[],
  removed: readonly RuleCondition[] = [],
): ActionRuleUpdate[] {
  const presets = CONDITION_PRESETS.filter((preset) => presetIds.includes(preset.id) && preset.when === decision);
  return cell.actions.map((action, i) => {
    const kept = cell.perAction[i].conditions.filter(
      (condition) => !isPresetCondition(condition) && !removed.some((r) => sameCondition(r, condition)),
    );
    const added = presets.filter((preset) => preset.actions.includes(action.id)).map((preset) => preset.condition);
    return { actionId: action.id, decision, conditions: [...kept, ...added] };
  });
}

/**
 * The saves when Space moves a cell to its next decision. Only for cells with no condition rows of
 * their own: a condition is written for one decision (an Allow that asks for outside recipients),
 * so cycling past it could loosen the rule. The page opens the drawer for those instead.
 */
export function cycledUpdates(cell: ResolvedCell): ActionRuleUpdate[] {
  if (cell.ownConditionCount > 0) throw new Error('A cell with conditions of its own is changed in the drawer.');
  return cellUpdates(cell, nextDecision(cell.decision ?? 'allow'), []);
}

/**
 * The grid as it will look once these saves land, for showing them before the gateway answers.
 * The gateway's answer replaces it. Clearing (decision null) makes the agent follow All agents;
 * a change to the All agents row shows on every agent that follows it.
 */
/**
 * The rules after hand-written policies were removed: a custom rule the gateway replaced is that
 * row's own Block now, and a removed policy no longer overrides anything. What a removed overriding
 * policy leaves behind (the grid's own decision) is only known once the grid reloads.
 */
export function applyRemoval(rules: RuleSet, removed: RemovedPolicy): RuleSet {
  const next: RuleSet = Object.fromEntries(
    Object.entries(rules).map(([id, row]) => [
      id,
      Object.fromEntries(
        Object.entries(row).map(([actionId, rule]) => [
          actionId,
          rule.overriddenBy === removed.policyId ? { ...rule, overriddenBy: null } : rule,
        ]),
      ),
    ]),
  );
  const target = removed.replacedBy;
  if (target) {
    const row = (next[target.agentId] ??= {});
    row[target.actionId] = {
      ...ruleOf(rules, target.agentId, target.actionId),
      decision: 'block',
      source: 'own',
      conditions: [],
      custom: false,
    };
  }
  return next;
}

export function applyUpdates(
  rules: RuleSet,
  agentId: string,
  updates: Array<{ actionId: string; decision: Decision | null; conditions: RuleCondition[] }>,
): RuleSet {
  const next: RuleSet = Object.fromEntries(Object.entries(rules).map(([id, row]) => [id, { ...row }]));
  for (const update of updates) {
    const row = (next[agentId] ??= {});
    const current = ruleOf(rules, agentId, update.actionId);
    const fallback = ruleOf(rules, ALL_AGENTS, update.actionId);
    row[update.actionId] =
      update.decision === null
        ? { ...current, decision: fallback.decision, source: 'inherited', conditions: [] }
        : { ...current, decision: update.decision, source: 'own', conditions: update.conditions };

    if (agentId === ALL_AGENTS && update.decision !== null) {
      for (const [id, other] of Object.entries(next)) {
        if (id === ALL_AGENTS) continue;
        const rule = other[update.actionId];
        if (!rule) continue;
        other[update.actionId] = {
          ...rule,
          ...(rule.source !== 'own' && !rule.overriddenBy ? { decision: update.decision, source: 'inherited' } : {}),
          inheritedConditions: update.conditions,
        };
      }
    }
  }
  return next;
}
