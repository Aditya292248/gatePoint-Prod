// Where a demo visitor is, for the guided setup page (GET /v1/demo/progress): whether their chat
// app has connected, and what happened to the invoice forward it was asked to make.
//
// - Connected means observed, never assumed: a grant of the visitor's that an MCP client has used
//   (lastUsedAt, set by mcp/auth.ts on an authenticated /mcp request). An approved consent whose
//   grant was never used is "authorized"; a consent screen bound to the visitor and not yet
//   answered is "consent_pending".
// - The app is named as Claude or ChatGPT only when its OAuth registration proves it: a Client ID
//   Metadata Document hosted on the vendor's domain, or redirect URIs that all point there (an
//   authorization code can only reach the redirect URI). A client_name is self-asserted, so
//   anything else is shown by its name as unverified.
// - The forward is the visitor's forward of the Contoso invoice (the one the demo prompt asks for),
//   else their forward of anything, made by any agent of theirs that has connected (a visitor who
//   reconnects gets a second agent). Among those, one still waiting for the visitor comes first, so
//   a newer forward that already finished never hides it; then the newest. others_waiting counts
//   the rest that wait. A forward whose approval has expired is not waiting, even before the sweeper
//   records that. othersSent counts the visitor's other forwards that were sent, so an older waiting
//   forward never hides that one already reached the outbox. Other actions, such as a draft, never
//   stand in.
// - The forward names the assistant that made it (its agent's grant), not the one that connected last.
// - "executed" comes from the ToolCall record; in_outbox says whether the simulated mailbox still
//   holds the message it sent (it lives in memory, so a gateway restart empties it).
import {
  ApprovalDecidedVia,
  ApprovalStatus,
  OAuthClientRegistration,
  ToolCallStatus,
  type Approval,
  type ToolCall,
} from "@prisma/client";
import { DEMO_PROMPT_MESSAGE_ID, demoMailbox } from "@gatepoint/connectors";

import { getConfig } from "../config";
import { TOO_MANY_PENDING_APPROVALS } from "../pipeline/approvalCap";
import { fakeSentMessageIds } from "../pipeline/connectors/gmail";
import { prisma } from "../prisma";
import { DEMO_FORWARD_ACTION, type DemoClient } from "./invitations";

export type ConnectionState = "not_started" | "consent_pending" | "authorized" | "connected";

export type ForwardStatus =
  /** Held for the visitor's decision. */
  | "waiting"
  /** The visitor denied the approval. */
  | "denied"
  /** A rule or the pending-approval limit refused it before anyone was asked; blockedReason says which. */
  | "blocked"
  /** Nobody decided in time. */
  | "expired"
  /** The visitor approved; the held call (or gatepoint_await_approval) has not run it yet. */
  | "approved"
  | "executing"
  /** The connector sent it (the ToolCall SUCCEEDED); inOutbox says whether the demo outbox still has it. */
  | "executed"
  /** It did not reach the mailbox, so nothing was sent. */
  | "failed"
  /** The gateway stopped mid-send, or the send timed out: it may or may not have gone. Never retried. */
  | "outcome_unknown";

/** A message of the demo mailbox, from the mailbox itself (the connector's data), never from the agent. */
export interface DemoMessage {
  id: string;
  subject: string;
  from: string;
  attachments: string[];
}

/** An OAuth client as the page may name it: kind only when its registration proves it. */
export interface SeenClient {
  kind: DemoClient | null;
  name: string;
  verified: boolean;
}

export interface DemoProgress {
  connection: {
    state: ConnectionState;
    client: SeenClient | null;
    agent: { id: string; name: string | null } | null;
  };
  forward: {
    toolCallId: string;
    approvalId: string | null;
    agentId: string;
    status: ForwardStatus;
    /** For "blocked": "rule" (a Block rule) or "approval_limit" (too many approvals already pending). */
    blockedReason: "rule" | "approval_limit" | null;
    recipients: string[];
    external: boolean;
    message: DemoMessage | null;
    createdAt: Date;
    decidedAt: Date | null;
    /** The assistant that made this forward. */
    client: SeenClient | null;
    /** For "executed" with the simulated mailbox: whether its outbox holds the sent message. */
    inOutbox: boolean | null;
    /** Other forwards of the visitor's that are waiting for a decision (approval not expired). */
    othersWaiting: number;
    /** Other forwards of the visitor's that the connector sent. */
    othersSent: number;
    /** Whether this forward is of the message the demo prompt asks for (the Contoso invoice). */
    promptInvoice: boolean;
  } | null;
}

const VENDOR_DOMAINS: Record<DemoClient, readonly string[]> = {
  claude: ["claude.ai", "claude.com", "anthropic.com"],
  chatgpt: ["chatgpt.com", "openai.com"],
};

function vendorOfHost(host: string): DemoClient | null {
  const name = host.toLowerCase();
  for (const [vendor, domains] of Object.entries(VENDOR_DOMAINS) as Array<[DemoClient, readonly string[]]>) {
    if (domains.some((domain) => name === domain || name.endsWith(`.${domain}`))) return vendor;
  }
  return null;
}

function httpsHost(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.hostname : null;
  } catch {
    return null;
  }
}

/** Claude or ChatGPT when the client's registration proves it, otherwise null. */
export function verifiedVendor(client: {
  registration: OAuthClientRegistration;
  clientId: string;
  redirectUris: string[];
}): DemoClient | null {
  if (client.registration === OAuthClientRegistration.METADATA_DOCUMENT) {
    const host = httpsHost(client.clientId);
    return host ? vendorOfHost(host) : null;
  }
  const vendors = client.redirectUris.map((uri) => {
    const host = httpsHost(uri);
    return host ? vendorOfHost(host) : null;
  });
  const [first] = vendors;
  return first && vendors.every((vendor) => vendor === first) ? first : null;
}

/**
 * The forward's status for the page. DENIED means three different things: the visitor denied it
 * (a reviewer-decided approval), nobody decided in time (approval_expired), or Gatepoint refused it
 * before asking anyone (a Block rule, or the pending-approval limit, with no approval at all).
 */
function forwardStatus(
  call: Pick<ToolCall, "status" | "errorCode">,
  approval: Pick<Approval, "status" | "decidedVia" | "expiresAt"> | null,
  now: Date,
): ForwardStatus {
  switch (call.status) {
    case ToolCallStatus.APPROVAL_PENDING:
      // Past its expiry nobody can decide it any more, even before the sweeper records that
      // (the same rule as pendingApprovalsWhere).
      return !approval?.expiresAt || approval.expiresAt <= now ? "expired" : "waiting";
    case ToolCallStatus.DENIED:
      if (call.errorCode === "approval_expired") return "expired";
      if (
        approval?.status === ApprovalStatus.DENIED &&
        approval.decidedVia !== null &&
        approval.decidedVia !== ApprovalDecidedVia.SYSTEM
      ) {
        return "denied";
      }
      return "blocked";
    case ToolCallStatus.APPROVED:
      return "approved";
    // PENDING is only written by the removed /v1/call path; treat it as in flight, never as final.
    case ToolCallStatus.PENDING:
    case ToolCallStatus.EXECUTING:
      return "executing";
    case ToolCallStatus.SUCCEEDED:
      return "executed";
    case ToolCallStatus.FAILED:
      // The mail API did not answer in time: the send may have happened.
      return call.errorCode === "upstream_timeout" ? "outcome_unknown" : "failed";
    case ToolCallStatus.OUTCOME_UNKNOWN:
      return "outcome_unknown";
  }
}

function blockedReason(call: Pick<ToolCall, "errorCode">): "rule" | "approval_limit" {
  return call.errorCode === TOO_MANY_PENDING_APPROVALS.code ? "approval_limit" : "rule";
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

function seededMessage(messageId: unknown): DemoMessage | null {
  if (typeof messageId !== "string") return null;
  const seed = demoMailbox().find((message) => message.id === messageId);
  if (!seed) return null;
  return {
    id: messageId,
    subject: seed.subject,
    from: seed.from,
    attachments: (seed.attachments ?? []).map((attachment) => attachment.filename),
  };
}

function seenClient(
  oauthClient: { name: string; clientId: string; registration: OAuthClientRegistration; redirectUris: string[] } | null,
): SeenClient | null {
  if (!oauthClient) return null;
  const kind = verifiedVendor(oauthClient);
  return { kind, name: oauthClient.name, verified: kind !== null };
}

/** Whether the simulated mailbox's outbox holds the message a succeeded call sent (null: no fake mailbox, or no id). */
function inDemoOutbox(tenantId: string, call: Pick<ToolCall, "connectionId" | "response">): boolean | null {
  if (getConfig().connectors.mode !== "fake" || !call.connectionId) return null;
  const sentId = (call.response as { id?: unknown } | null)?.id;
  if (typeof sentId !== "string") return null;
  return fakeSentMessageIds({ tenantId, connectionId: call.connectionId }).includes(sentId);
}

export async function demoProgress(tenantId: string, userId: string): Promise<DemoProgress> {
  const grants = await prisma.agentUserGrant.findMany({
    where: { tenantId, userId, revokedAt: null },
    include: {
      agent: { select: { id: true, name: true } },
      oauthClient: { select: { name: true, clientId: true, registration: true, redirectUris: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  // The grant to report: the most recently used one, else the newest.
  const used = grants
    .filter((grant) => grant.lastUsedAt)
    .sort((a, b) => b.lastUsedAt!.getTime() - a.lastUsedAt!.getTime());
  const grant = used[0] ?? grants[0] ?? null;

  let state: ConnectionState;
  if (used.length > 0) state = "connected";
  else if (grant) state = "authorized";
  else {
    const pending = await prisma.oAuthAuthorizationRequest.count({
      where: { tenantId, userId, decidedAt: null, expiresAt: { gt: new Date() } },
    });
    state = pending > 0 ? "consent_pending" : "not_started";
  }

  const client = seenClient(grant?.oauthClient ?? null);

  let forward: DemoProgress["forward"] = null;
  if (used.length > 0) {
    const forwards = { tenantId, userId, agentId: { in: used.map((g) => g.agentId) }, actionId: DEMO_FORWARD_ACTION };
    const query = {
      orderBy: { createdAt: "desc" as const },
      include: { approvals: { orderBy: { createdAt: "desc" as const }, take: 1 } },
    };
    const contoso = { ...forwards, args: { path: ["messageId"], equals: DEMO_PROMPT_MESSAGE_ID } };
    const now = new Date();
    const waiting = {
      status: ToolCallStatus.APPROVAL_PENDING,
      approvals: { some: { status: ApprovalStatus.PENDING, expiresAt: { gt: now } } },
    };
    let call = null;
    for (const where of [{ ...contoso, ...waiting }, contoso, { ...forwards, ...waiting }, forwards]) {
      call = await prisma.toolCall.findFirst({ where, ...query });
      if (call) break;
    }
    if (call) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const derived = ((call.evaluatedPayload as { derived?: Record<string, unknown> } | null)?.derived ??
        {}) as Record<string, unknown>;
      const approval = call.approvals[0] ?? null;
      const status = forwardStatus(call, approval, now);
      const others = { ...forwards, id: { not: call.id } };
      const [othersWaiting, othersSent] = await Promise.all([
        prisma.toolCall.count({ where: { ...others, ...waiting } }),
        prisma.toolCall.count({ where: { ...others, status: ToolCallStatus.SUCCEEDED } }),
      ]);
      const madeBy = used.find((g) => g.agentId === call.agentId) ?? null;
      forward = {
        toolCallId: call.id,
        approvalId: approval?.id ?? null,
        agentId: call.agentId,
        status,
        blockedReason: status === "blocked" ? blockedReason(call) : null,
        recipients: [...stringList(args.to), ...stringList(args.cc), ...stringList(args.bcc)],
        external: derived.external_recipients === true,
        message: seededMessage(args.messageId),
        createdAt: call.createdAt,
        decidedAt: approval?.decidedAt ?? null,
        client: seenClient(madeBy?.oauthClient ?? null),
        inOutbox: status === "executed" ? inDemoOutbox(tenantId, call) : null,
        othersWaiting,
        othersSent,
        promptInvoice: args.messageId === DEMO_PROMPT_MESSAGE_ID,
      };
    }
  }

  return {
    connection: { state, client, agent: grant ? { id: grant.agent.id, name: grant.agent.name } : null },
    forward,
  };
}
