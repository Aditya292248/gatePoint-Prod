/**
 * The reviewer's view of a held call: one plain sentence built from the action's validated args
 * and the facts the gateway derived from them, plus warning flags (an external recipient), and a
 * Details view of the args without email bodies or attachment content.
 *
 * Everything shown here came from the agent, so it is shortened and stripped of control
 * characters. Email text (create_draft's body, forward's note) and attachment content never leave
 * the gateway through these routes: the Details view shows only their length.
 */
import {
  actionFlags,
  actionSummary,
  displayText,
  factAskReason,
  type ActionTarget,
  type ApprovalFlag,
  type DerivedFacts,
} from "@gatepoint/connectors";

import { connectorRegistry } from "../pipeline/connectors";

// A warning beside the sentence ("External recipient"), from the action's wording.flags.
export type { ApprovalFlag };

export interface ActionSummary {
  /** The action's title from its manifest ("Forward an email"), or its id for an unknown action. */
  title: string;
  /** e.g. Forward message "18c2f" to billing@evil-payments.com · external recipient */
  summary: string;
  flags: ApprovalFlag[];
}

// Fields whose string value is (part of) an email's text, and the base64 content of attachments.
// The Logs page (logs/preview.ts) hides the same fields.
export const BODY_FIELDS: ReadonlySet<string> = new Set(["body", "note", "text", "html"]);
export const CONTENT_FIELDS: ReadonlySet<string> = new Set(["contentBase64", "raw"]);

/** One line of agent-supplied text, safe to show (see @gatepoint/connectors displayText). */
export { displayText };

/**
 * Summarizes a held call from its validated args and derived facts. `derived` should be what the
 * policy saw (ToolCall.evaluatedPayload.derived); when it is missing (older rows) it is derived again
 * from the args. `target` is the target policy decided on (evaluatedPayload.target), when recorded.
 */
export function summarizeAction(
  actionId: string,
  rawArgs: unknown,
  derived: DerivedFacts | null,
  tenantVerifiedDomains: readonly string[] = [],
  target: ActionTarget | null = null,
): ActionSummary {
  const action = connectorRegistry.findAction(actionId);
  const title = action?.title ?? actionId;
  const args =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};

  let facts = derived;
  if (!facts && action) {
    try {
      facts = action.derive(action.args.parse(args), { tenantVerifiedDomains });
    } catch {
      facts = null;
    }
  }
  const flags = action ? actionFlags(action, facts ?? {}) : [];
  const suffix = flags.map((flag) => ` · ${flag.label.toLowerCase()}`).join("");
  // The action's own sentence (its manifest's wording), else its title.
  const sentence = action ? actionSummary(action, args, target) : title;
  return { title, summary: `${sentence}${suffix}`, flags };
}

/** The derived facts a call's policy evaluation saw, from ToolCall.evaluatedPayload. */
export function storedDerivedFacts(evaluatedPayload: unknown): DerivedFacts | null {
  if (!evaluatedPayload || typeof evaluatedPayload !== "object") return null;
  const derived = (evaluatedPayload as { derived?: unknown }).derived;
  return derived && typeof derived === "object" && !Array.isArray(derived) ? (derived as DerivedFacts) : null;
}

/**
 * The target a call's policy evaluation covered (ToolCall.evaluatedPayload.target): what it acts on,
 * with an omitted branch resolved, e.g. { repo: "acme/web", branch: "main" }. Null for an action
 * without one, or a row that has none.
 */
export function storedTarget(evaluatedPayload: unknown): ActionTarget | null {
  if (!evaluatedPayload || typeof evaluatedPayload !== "object") return null;
  const target = (evaluatedPayload as { target?: unknown }).target;
  if (!target || typeof target !== "object" || Array.isArray(target)) return null;
  const entries = Object.entries(target);
  return entries.every(([, value]) => typeof value === "string") ? (Object.fromEntries(entries) as ActionTarget) : null;
}

/**
 * The args for the Details view: email text (bodies, notes) and attachment content replaced by
 * their length. Everything else is kept as the agent sent it.
 */
export function argsForReview(value: unknown, key?: string): unknown {
  if (typeof value === "string" && key) {
    if (CONTENT_FIELDS.has(key)) {
      return `[attachment content, ${value.length} base64 characters, not shown]`;
    }
    if (BODY_FIELDS.has(key)) {
      return `[email text, ${value.length} characters, not shown]`;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => argsForReview(entry, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, argsForReview(entry, name)]));
  }
  return value;
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * "Why you're being asked", in words: Permissions grid rules get a sentence of their own (the
 * engine's reason for them is technical, like "Default policy effect (require_approval) for
 * grid:..."); a hand-written policy's rule keeps the reason its author wrote.
 */
export function reviewReason(
  reason: string | null,
  policyIdentifier: string | null,
  actionTitle: string,
): string | null {
  const grid =
    (policyIdentifier?.startsWith("grid:") ? policyIdentifier : null) ??
    /Default policy effect \([^)]*\) for (grid:\S+)/.exec(reason ?? "")?.[1] ??
    null;
  if (!grid) return reason ? displayText(reason, 300) : null;

  const [, agentKey, actionId] = grid.split(":");
  const scope = agentKey === "*" ? "for all agents" : "for this agent";
  const condition = /^Grid condition \d+: (\S+)/.exec(reason ?? "")?.[1];
  if (condition) {
    // What the field means comes from the action's own fact declaration (askReason).
    const action = actionId ? connectorRegistry.findAction(actionId) : undefined;
    const why = (action && factAskReason(action, condition)) ?? "when one of its conditions matches";
    return `Your Permissions rule ${scope} asks you before it can ${lowerFirst(actionTitle)} ${why}.`;
  }
  return `Your Permissions rule ${scope} says to ask you before it can ${lowerFirst(actionTitle)}.`;
}
