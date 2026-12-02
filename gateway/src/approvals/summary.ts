/**
 * The reviewer's view of a held call: one plain sentence built from the action's validated args
 * and the facts the gateway derived from them, plus warning flags (an external recipient), and a
 * Details view of the args without email bodies or attachment content.
 *
 * Everything shown here came from the agent, so it is shortened and stripped of control
 * characters. Email text (create_draft's body, forward's note) and attachment content never leave
 * the gateway through these routes: the Details view shows only their length.
 */
import type { ActionTarget, DerivedFacts } from "@gatepoint/connectors";

import { connectorRegistry } from "../pipeline/connectors";

export type ApprovalFlagCode = "external_recipient";

export interface ApprovalFlag {
  code: ApprovalFlagCode;
  label: string;
}

export interface ActionSummary {
  /** The action's title from its manifest ("Forward an email"), or its id for an unknown action. */
  title: string;
  /** e.g. Forward message "18c2f" to billing@evil-payments.com · external recipient */
  summary: string;
  flags: ApprovalFlag[];
}

const MAX_TEXT = 80;
const MAX_RECIPIENTS_SHOWN = 3;
// Fields whose string value is (part of) an email's text, and the base64 content of attachments.
const BODY_FIELDS = new Set(["body", "note", "text", "html"]);
const CONTENT_FIELDS = new Set(["contentBase64", "raw"]);

/** One line of agent-supplied text, safe to show: no control characters, at most `max` characters. */
export function displayText(value: unknown, max = MAX_TEXT): string {
  const text = String(value ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

function recipientsText(args: Record<string, unknown>): string {
  const all = [...stringList(args.to), ...stringList(args.cc), ...stringList(args.bcc)].map((r) => displayText(r));
  if (all.length === 0) return "nobody";
  const shown = all.slice(0, MAX_RECIPIENTS_SHOWN).join(", ");
  const more = all.length - MAX_RECIPIENTS_SHOWN;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

function recipientFlags(derived: DerivedFacts): ApprovalFlag[] {
  if (derived.external_recipients !== true) return [];
  const count = typeof derived.recipient_count === "number" ? derived.recipient_count : 1;
  return [{ code: "external_recipient", label: count > 1 ? "External recipients" : "External recipient" }];
}

const quoted = (value: unknown) => `"${displayText(value)}"`;

/**
 * Where a GitHub branch write lands, as policy decided it: the recorded target's repository and branch,
 * else (a row without one) the args, with an omitted branch read as "the default branch".
 */
function branchWhere(args: Record<string, unknown>, branchArg: string, target: ActionTarget | null): string {
  const repo = displayText(target?.repo ?? args.repo);
  const branch = target?.branch ?? args[branchArg];
  return `${repo} on ${branch === undefined ? "the default branch" : `branch ${displayText(branch)}`}`;
}

/** The sentence for one action, without the flag suffix. */
function sentence(actionId: string, args: Record<string, unknown>, title: string, target: ActionTarget | null): string {
  switch (actionId) {
    case "github.commit_file":
      return `Commit ${quoted(args.path)} to ${branchWhere(args, "branch", target)}`;
    case "github.create_pull_request":
      return `Open pull request ${quoted(args.title)} from ${displayText(args.head)} into ${branchWhere(args, "base", target)}`;
    case "gmail.forward":
      return `Forward message ${quoted(args.messageId)} to ${recipientsText(args)}`;
    case "gmail.create_draft": {
      const attachments = Array.isArray(args.attachments) ? args.attachments.length : 0;
      const withAttachments = attachments > 0 ? ` with ${attachments} attachment${attachments > 1 ? "s" : ""}` : "";
      return `Draft ${quoted(args.subject)} to ${recipientsText(args)}${withAttachments}`;
    }
    case "gmail.get_message":
      return `Read message ${quoted(args.messageId)}`;
    case "gmail.search_messages":
      return typeof args.query === "string" && args.query.trim()
        ? `Search email for ${quoted(args.query)}`
        : "List the newest emails";
    default:
      return title;
  }
}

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
  const flags = recipientFlags(facts ?? {});
  const suffix = flags.map((flag) => ` · ${flag.label.toLowerCase()}`).join("");
  return { title, summary: `${sentence(actionId, args, title, target)}${suffix}`, flags };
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

// What a grid condition's field means, for "Why you're being asked".
const CONDITION_FIELDS: Record<string, string> = {
  "derived.external_recipients": "when it is addressed to someone outside your workspace",
  "derived.recipient_domains": "because of where it is addressed",
  "derived.recipient_count": "because of how many people it is addressed to",
  "derived.attachment_count": "because of its attachments",
};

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

  const agentKey = grid.split(":")[1];
  const scope = agentKey === "*" ? "for all agents" : "for this agent";
  const condition = /^Grid condition \d+: (\S+)/.exec(reason ?? "")?.[1];
  if (condition) {
    const why = CONDITION_FIELDS[condition] ?? "when one of its conditions matches";
    return `Your Permissions rule ${scope} asks you before it can ${lowerFirst(actionTitle)} ${why}.`;
  }
  return `Your Permissions rule ${scope} says to ask you before it can ${lowerFirst(actionTitle)}.`;
}
