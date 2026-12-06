// The words the dashboard uses for an action (ActionDefinition.wording), with the defaults a
// connector without wording gets. The gateway builds approvals, Activity and rule-preview lines from
// these, so it names no connector itself.
import type { ActionTarget, AnyActionDefinition, ApprovalFlag, DerivedFacts } from "./types.js";

const MAX_TEXT = 80;

// One line of agent-supplied text, safe to show: no control or bidi characters, whitespace
// collapsed, at most `max` characters.
export function displayText(value: unknown, max = MAX_TEXT): string {
  const text = String(value ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// displayText in double quotes: `"Q4 numbers"`.
export const quotedText = (value: unknown, max = MAX_TEXT): string => `"${displayText(value, max)}"`;

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

type Worded = Pick<AnyActionDefinition, "title" | "wording">;

// "forward an email", as in "Claude asked to forward an email".
export function actionPhrase(action: Worded): string {
  return action.wording?.phrase ?? lowerFirst(action.title);
}

// "Gmail forward", as in "Gmail forward ran in 212 ms".
export function actionNoun(action: Worded): string {
  return action.wording?.noun ?? action.title;
}

// The reviewer's sentence for a held call. A wording function that throws on odd args falls back
// to the title: the reviewer still sees the args in Details.
export function actionSummary(
  action: Worded,
  args: Readonly<Record<string, unknown>>,
  target: ActionTarget | null,
): string {
  try {
    return action.wording?.summary?.(args, target) ?? action.title;
  } catch {
    return action.title;
  }
}

// The reviewer's warnings for a held call, from its derived facts.
export function actionFlags(action: Pick<AnyActionDefinition, "wording">, derived: DerivedFacts): ApprovalFlag[] {
  try {
    return [...(action.wording?.flags?.(derived) ?? [])];
  } catch {
    return [];
  }
}

// Why a rule on `field` ("derived.external_recipients") asks: the fact's askReason, if it has one.
export function factAskReason(action: Pick<AnyActionDefinition, "facts">, field: string): string | undefined {
  const name = field.startsWith("derived.") ? field.slice("derived.".length) : undefined;
  return name && Object.prototype.hasOwnProperty.call(action.facts, name) ? action.facts[name].askReason : undefined;
}

// The rule preview's line for a call, from its derived facts only.
export function actionPreview(action: Worded, derived: DerivedFacts): string {
  try {
    return action.wording?.preview?.(derived) ?? action.title;
  } catch {
    return action.title;
  }
}
