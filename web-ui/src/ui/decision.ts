/** The three rule outcomes, in the order the UI shows them. */
export type Decision = 'allow' | 'ask' | 'block';

export const DECISIONS: readonly Decision[] = ['allow', 'ask', 'block'];

export const DECISION_LABEL: Record<Decision, string> = { allow: 'Allow', ask: 'Ask for approval', block: 'Block' };

/** Text, tint and border for a status, as in the dashboard's status pills. */
export const DECISION_TONE: Record<Decision, string> = {
  allow: 'border-gp-allow-tint/25 bg-gp-allow-tint/[0.1] text-gp-allow',
  ask: 'border-gp-ask-tint/25 bg-gp-ask-tint/[0.1] text-gp-ask',
  block: 'border-gp-block-tint/25 bg-gp-block-tint/[0.1] text-gp-block',
};

export const DECISION_DOT: Record<Decision, string> = {
  allow: 'bg-gp-allow-dot',
  ask: 'bg-gp-ask-dot',
  block: 'bg-gp-block-dot',
};

export const DECISION_TEXT: Record<Decision, string> = {
  allow: 'text-gp-allow',
  ask: 'text-gp-ask',
  block: 'text-gp-block',
};
