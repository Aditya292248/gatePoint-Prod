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
