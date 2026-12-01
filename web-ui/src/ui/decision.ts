import { Ban, Check, Hand, type LucideIcon } from 'lucide-react';

/** The three rule outcomes, in the order the UI shows them. */
export type Decision = 'allow' | 'ask' | 'block';

export const DECISIONS: readonly Decision[] = ['allow', 'ask', 'block'];

export const DECISION_LABEL: Record<Decision, string> = { allow: 'Allow', ask: 'Ask for approval', block: 'Block' };

export const DECISION_ICON: Record<Decision, LucideIcon> = { allow: Check, ask: Hand, block: Ban };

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

/** One segment of a SegmentedToggle. */
export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  /** Colors the selected segment with a status tone. */
  tone?: Decision;
  disabled?: boolean;
}

export const DECISION_OPTIONS: SegmentedOption<Decision>[] = DECISIONS.map((value) => ({
  value,
  label: DECISION_LABEL[value],
  icon: DECISION_ICON[value],
  tone: value,
}));
