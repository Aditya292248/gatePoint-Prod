import { ALL_AGENTS, type Decision, type Rule, type RuleKey, type RuleSet, type VerbId } from '../../data/types';

export const ruleKey = (toolId: string, verb: VerbId): RuleKey => `${toolId}.${verb}`;

export interface ResolvedRule extends Rule {
  /** True when the agent has no rule of its own and follows All agents. */
  inherit: boolean;
}

/** The rule that applies to an agent: its own, or the All agents default. */
export function resolveRule(rules: RuleSet, agentId: string, key: RuleKey): ResolvedRule {
  const own = rules[agentId]?.[key];
  if (own) return { ...own, inherit: false };
  const fallback = rules[ALL_AGENTS]?.[key] ?? { decision: 'ask' as Decision };
  return { ...fallback, inherit: agentId !== ALL_AGENTS };
}

/** One sentence describing a rule, e.g. "Asks you before it can delete email". */
export function describeRule(rule: Pick<Rule, 'decision' | 'long'>, phrase: string): string {
  if (rule.long) return rule.long;
  if (rule.decision === 'allow') return `Can ${phrase} without asking`;
  if (rule.decision === 'ask') return `Asks you before it can ${phrase}`;
  return `Can't ${phrase}`;
}

const NEXT: Record<Decision, Decision> = { allow: 'ask', ask: 'block', block: 'allow' };

export const nextDecision = (decision: Decision) => NEXT[decision];

export const sameConditions = (a: string[] = [], b: string[] = []) => a.join() === b.join();

const conditionCount = (n: number) => `${n} ${n === 1 ? 'condition' : 'conditions'}`;

/**
 * The rule after Space moves a cell to its next decision. Conditions, approver and
 * message stay. The cell note and sentence come back when the decision returns to
 * the one the rule was loaded with; otherwise the note just counts conditions.
 */
export function cycledRule(current: ResolvedRule, loaded: ResolvedRule): Rule {
  const { inherit: _inherit, short: _short, long: _long, ...rest } = current;
  const decision = nextDecision(current.decision);
  const rule: Rule = { ...rest, decision };
  if (decision === loaded.decision && sameConditions(current.conditions, loaded.conditions)) {
    if (loaded.short) rule.short = loaded.short;
    if (loaded.long) rule.long = loaded.long;
  } else if (current.conditions?.length) {
    rule.short = conditionCount(current.conditions.length);
  }
  return rule;
}
