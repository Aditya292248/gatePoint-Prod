/**
 * One plain-language line per decision log entry, for the Activity page: "Claude · Priya asked to
 * forward an email to billing@evil-payments.com", "Rule 'external recipients' matched → Ask",
 * "Denied by Aditya in the dashboard".
 *
 * Built at read time from the entry's payload plus names the dashboard already shows (agents,
 * workspace members) and, for a call, the recipients and draft subject of its stored arguments.
 * Never the email body, the forward note or the tool result.
 */
import { actionNoun as nounOf, actionPhrase } from "@gatepoint/connectors";

import { providerEntry } from "../connections/providers";
import { connectorRegistry } from "../pipeline/connectors";
import { GENESIS_KIND, type DecisionKind } from "./chain";

export type EntryTone = "allow" | "ask" | "block" | "info" | "neutral";

/** The parts of a tool call the line may use. */
export interface CallContext {
  agentId: string;
  userId: string | null;
  actionId: string | null;
  /** Recipients from the call's `to` argument, if it has one. */
  to: string[];
  /** The argument the action's wording quotes (wording.quotedArg, e.g. a draft's subject). */
  subject: string | null;
}

export interface DescribeContext {
  call?: CallContext;
  agentName: (agentId: string | null | undefined) => string | null;
  userName: (userId: string | null | undefined) => string | null;
}

export interface DescribedEntry {
  line: string;
  tone: EntryTone;
}

type Payload = Record<string, unknown>;

const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** What an action does, as "asked to <phrase>" (its manifest's wording); "run <id>" for an unknown one. */
function phraseOf(actionId: string): string {
  const action = connectorRegistry.findAction(actionId);
  return action ? actionPhrase(action) : `run ${actionId}`;
}

/** The short name of an action in the other lines ("Gmail forward ran in 212 ms"). */
function actionNoun(actionId: string | null): string {
  if (!actionId) return "the action";
  const action = connectorRegistry.findAction(actionId);
  return action ? nounOf(action) : actionId;
}

/** The action a grid policy (grid:<agentKey>:<actionId>) sets, and for whom; `agent` names an unknown agent. */
function gridPolicy(policy: string, ctx: DescribeContext, agent: string): { noun: string; target: string } {
  const [, agentKey, actionId] = policy.split(":");
  return {
    noun: actionNoun(actionId ?? null),
    target: agentKey === "*" ? "all agents" : (ctx.agentName(agentKey) ?? agent),
  };
}

const EFFECT_LABELS: Record<string, string> = { allow: "Allow", require_approval: "Ask", deny: "Block" };
const EFFECT_TONES: Record<string, EntryTone> = { allow: "allow", require_approval: "ask", deny: "block" };

function recipients(to: string[]): string {
  if (to.length === 0) return "";
  const [first, ...rest] = to;
  return rest.length === 0 ? first : `${first} and ${rest.length} other${rest.length === 1 ? "" : "s"}`;
}

function quote(text: string, max = 80): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return `'${clean.length > max ? `${clean.slice(0, max - 1)}…` : clean}'`;
}

/** "Claude · Priya", "Claude", or "An agent". */
function who(ctx: DescribeContext, agentId: string | null, userId: string | null): string {
  const agent = ctx.agentName(agentId) ?? "An agent";
  const user = ctx.userName(userId);
  return user ? `${agent} · ${user}` : agent;
}

function describeRequest(payload: Payload, ctx: DescribeContext): string {
  const call = ctx.call;
  const actionId = str(payload.actionId) ?? call?.actionId ?? null;
  const subject = who(ctx, str(payload.agentId) ?? call?.agentId ?? null, str(payload.userId) ?? call?.userId ?? null);
  let line = `${subject} asked to ${actionId ? phraseOf(actionId) : "run an action"}`;

  if (call?.subject) line += ` ${quote(call.subject)}`;
  if (call && call.to.length > 0) {
    line += ` to ${recipients(call.to)}`;
  } else {
    // The call's arguments are gone (or it has none): fall back to the derived recipient domains.
    const derived = payload.derived as Payload | undefined;
    const domains = Array.isArray(derived?.recipient_domains) ? derived.recipient_domains.filter(str) : [];
    if (domains.length > 0) line += ` to an address at ${domains.join(", ")}`;
  }
  return line;
}

/** "external recipients" for the grid condition reason "Grid condition 1: derived.external_recipients equals". */
function ruleLabel(ruleId: string, reason: string | null): string {
  const field = reason?.match(/^Grid condition \d+: (\S+)/)?.[1];
  if (field) return field.split(".").pop()!.replace(/_/g, " ");
  return ruleId;
}

/** A call its rule set to Ask, denied because too many approvals were already waiting. */
function describeApprovalCap(payload: Payload): DescribedEntry {
  const cap = (payload.approvalCap ?? {}) as Payload;
  const pending = typeof cap.pending === "number" ? cap.pending : null;
  const waiting = pending === null ? "Too many approvals" : `${pending} approval${pending === 1 ? "" : "s"}`;
  const where = cap.limit === "agent" ? " for this agent" : cap.limit === "tenant" ? " in the workspace" : "";
  return { line: `Ask → Block: ${waiting} ${pending === 1 ? "was" : "were"} already waiting${where}`, tone: "block" };
}

function describePolicy(payload: Payload, ctx: DescribeContext): DescribedEntry {
  const effect = str(payload.effect) ?? "";
  const label = EFFECT_LABELS[effect] ?? effect;
  const tone = EFFECT_TONES[effect] ?? "neutral";
  const ruleId = str(payload.ruleId);
  const policy = str(payload.policyIdentifier);

  if (str(payload.reason) === "too_many_pending_approvals") return describeApprovalCap(payload);
  if (ruleId) return { line: `Rule ${quote(ruleLabel(ruleId, str(payload.reason)))} matched → ${label}`, tone };
  if (policy?.startsWith("grid:")) {
    const { noun, target } = gridPolicy(policy, ctx, "this agent");
    return { line: `${noun} is set to ${label} for ${target}`, tone };
  }
  const person = personLayerPolicy(policy);
  if (person) {
    const who = ctx.userName(person.userId) ?? "a former member";
    return person.self
      ? { line: `${who}'s own setting for ${actionNoun(person.actionId)} → ${label}`, tone }
      : { line: `${actionNoun(person.actionId)} is set to ${label} for ${who}`, tone };
  }
  if (policy) return { line: `Policy ${quote(policy)} decided → ${label}`, tone };
  return { line: `No rule applied, so the default → ${label}`, tone };
}

/** person:<userId>:<actionId> (an admin's person row) or self:<userId>:<actionId> (their own setting). */
function personLayerPolicy(policy: string | null): { self: boolean; userId: string; actionId: string } | null {
  const match = policy ? /^(person|self):([^:]+):(.+)$/.exec(policy) : null;
  return match ? { self: match[1] === "self", userId: match[2], actionId: match[3] } : null;
}

function describeApproval(payload: Payload, ctx: DescribeContext): DescribedEntry {
  const decision = str(payload.decision);
  const via = str(payload.decidedVia);
  // The sweeper (approvals/sweeper.ts) denies approvals nobody decided in time.
  if (via === "system" && str(payload.reason) === "expired") {
    return { line: "Expired: nobody approved it in time, so it did not run", tone: "block" };
  }
  const verb = decision === "approved" ? "Approved" : decision === "denied" ? "Denied" : "Decided";
  const by =
    str(payload.actorKind) === "root"
      ? "an operator (root token)"
      : (ctx.userName(str(payload.decidedByUserId)) ?? "a former member");
  const where = via === "slack" ? " in Slack" : via === "dashboard" ? " in the dashboard" : "";
  return {
    line: `${verb} by ${by}${where}`,
    tone: decision === "approved" ? "allow" : decision === "denied" ? "block" : "neutral",
  };
}

function describeExecuted(payload: Payload, ctx: DescribeContext): DescribedEntry {
  const noun = actionNoun(str(payload.actionId) ?? ctx.call?.actionId ?? null);
  const ms = typeof payload.durationMs === "number" ? ` in ${payload.durationMs} ms` : "";
  const outcome = str(payload.outcome);
  if (outcome === "succeeded") return { line: `${noun} ran${ms}`, tone: "allow" };
  if (outcome === "withheld") return { line: `${noun} ran${ms}; the result was withheld from the agent`, tone: "ask" };
  const code = str(payload.errorCode);
  const ran = payload.upstreamCompleted === true ? "ran but failed" : "failed";
  return { line: `${noun} ${ran}${code ? ` (${code})` : ""}`, tone: "block" };
}

function describeRuleChange(payload: Payload, ctx: DescribeContext): DescribedEntry {
  const by = ctx.userName(str(payload.changedByUserId)) ?? "An admin";
  const change = str(payload.change);
  const verb = change === "created" ? "created" : change === "disabled" ? "cleared" : "changed";
  const policy = str(payload.policyIdentifier);
  if (str(payload.reason) === "custom_removed") {
    // An admin removed a hand-written policy: a custom grid rule became Block, any other one stopped applying.
    if (policy?.startsWith("grid:")) {
      const { noun, target } = gridPolicy(policy, ctx, "an agent");
      return { line: `${by} removed the custom ${noun} rule for ${target}; it now blocks`, tone: "info" };
    }
    return { line: `${by} removed custom policy ${quote(policy ?? "unnamed")}`, tone: "info" };
  }
  if (policy?.startsWith("grid:")) {
    const { noun, target } = gridPolicy(policy, ctx, "an agent");
    return { line: `${by} ${verb} the ${noun} permission for ${target}`, tone: "info" };
  }
  const person = personLayerPolicy(policy ?? null);
  if (person) {
    const who = ctx.userName(person.userId) ?? "a former member";
    return person.self
      ? { line: `${by} ${verb} their own ${actionNoun(person.actionId)} setting`, tone: "info" }
      : { line: `${by} ${verb} the ${actionNoun(person.actionId)} permission for ${who}`, tone: "info" };
  }
  const versions =
    payload.oldVersion != null && payload.newVersion != null
      ? ` (v${payload.oldVersion} → v${payload.newVersion})`
      : "";
  return { line: `${by} ${verb} policy ${quote(policy ?? "unnamed")}${versions}`, tone: "info" };
}

/** The plain-language line and tone for one entry. */
export function describeEntry(kind: string, payload: Payload, ctx: DescribeContext): DescribedEntry {
  switch (kind as DecisionKind | typeof GENESIS_KIND) {
    case GENESIS_KIND:
      return { line: "Decision log started", tone: "neutral" };
    case "call.requested":
      return { line: describeRequest(payload, ctx), tone: "neutral" };
    case "policy.decided":
      return describePolicy(payload, ctx);
    case "approval.requested":
      return { line: "Held for approval", tone: "ask" };
    case "approval.decided":
      return describeApproval(payload, ctx);
    case "call.executed":
      return describeExecuted(payload, ctx);
    case "call.outcome_unknown":
      return { line: "The outcome is unknown: the gateway stopped while the action ran", tone: "ask" };
    case "rule.changed":
      return describeRuleChange(payload, ctx);
    case "connection.added": {
      const owner = ctx.userName(str(payload.ownerUserId)) ?? "A member";
      const again = payload.reconnected === true ? " again" : "";
      return { line: `${owner} connected ${connectorName(payload)}${again}`, tone: "info" };
    }
    case "connection.revoked": {
      const owner = ctx.userName(str(payload.ownerUserId));
      const by = ctx.userName(str(payload.revokedByUserId)) ?? "A member";
      const whose = owner && owner !== by ? `${owner}'s ` : "";
      return { line: `${by} disconnected ${whose}${connectorName(payload)}`, tone: "info" };
    }
    default:
      return { line: kind, tone: "neutral" };
  }
}

/**
 * What a connection entry was for: a connector's name ("Gmail", in older entries), else its
 * provider's ("Google" account, for one connection serving several connectors).
 */
function connectorName(payload: Payload): string {
  const id = str(payload.connectorId);
  if (!id) return "a connector";
  const connector = connectorRegistry.connector(id);
  if (connector) return connector.manifest.name;
  const provider = providerEntry(id);
  return provider ? `a ${provider.name} account` : id;
}

/** Recipients and the argument the action's wording quotes, from stored call arguments; nothing else is read. */
export function callArgsSummary(actionId: string | null, args: unknown): Pick<CallContext, "to" | "subject"> {
  const record = args && typeof args === "object" && !Array.isArray(args) ? (args as Payload) : {};
  const to = Array.isArray(record.to) ? record.to.filter((value): value is string => typeof value === "string") : [];
  const quotedArg = actionId ? connectorRegistry.findAction(actionId)?.wording?.quotedArg : undefined;
  const subject = quotedArg ? str(record[quotedArg]) : null;
  return { to, subject };
}
