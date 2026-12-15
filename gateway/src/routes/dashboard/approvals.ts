// /v1/dashboard/approvals: the approvals inbox. GET lists a tenant's held calls ("Ask me"), pending or
// decided, each with a one-line summary built here from the call's args and derived facts; GET
// /:approvalId adds the args for a Details view. Neither ever returns email text or attachment
// content (approvals/summary.ts). Approving and denying one go through
// POST /v1/dashboard/tool-calls/:callId/approve | deny (toolCalls.ts), which call decide().
//
// Each item carries the run id its call was labeled with (execution_id), so the inbox can show a
// run's calls of one action as one card. POST /v1/dashboard/approvals/run/approve | deny answers
// such a group at once: { approval_ids } (the ones the reviewer saw), each decided by decide() in
// turn (approvals/decideRun.ts), with a result per approval.
import express from "express";
import {
  ApprovalDecidedVia,
  ApprovalStatus,
  PermissionLayer,
  type Approval,
  type MembershipRole,
  type Prisma,
} from "@prisma/client";
import { z } from "zod";

import { decisionRefusal, hasAnotherReviewer, type ApprovalDecision } from "../../approvals/decide";
import { decideRun, MAX_RUN_APPROVALS } from "../../approvals/decideRun";
import { inboxApprovalsWhere, pendingApprovalsWhere } from "../../approvals/pending";
import {
  argsForReview,
  reviewReason,
  storedDerivedFacts,
  storedTarget,
  summarizeAction,
  type ApprovalFlag,
} from "../../approvals/summary";
import { HttpError } from "../../lib/errors";
import { asyncHandler } from "../../lib/asyncHandler";
import { logger } from "../../lib/logger";
import { prisma } from "../../prisma";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { hasTenantRole, requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { boundForStorage } from "../../pipeline/executeAction";
import { connectorRegistry } from "../../pipeline/connectors";
import { sendDecisionWebhook } from "../../utils/webhook";
import { idSchema } from "./shared";

const listQuerySchema = z.object({
  status: z.enum(["pending", "decided"]).default("pending"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

type InboxStatus = "pending" | "approved" | "denied" | "expired";

const DECIDED_VIA: Record<ApprovalDecidedVia, "dashboard" | "slack" | "system"> = {
  DASHBOARD: "dashboard",
  SLACK: "slack",
  SYSTEM: "system",
};

// Decided, or no longer decidable because it expired before anyone answered.
const decidedWhere = (tenantId: string, now: Date): Prisma.ApprovalWhereInput => ({
  ...inboxApprovalsWhere(tenantId),
  OR: [
    { status: { in: [ApprovalStatus.APPROVED, ApprovalStatus.DENIED] } },
    { status: ApprovalStatus.PENDING, OR: [{ expiresAt: null }, { expiresAt: { lte: now } }] },
  ],
});

const INCLUDE = {
  agent: { select: { id: true, name: true } },
  toolCall: {
    select: {
      id: true,
      actionId: true,
      status: true,
      // Not args: a held call keeps them in full (attachments included). The reviewer's view is
      // the bounded copy on the approval (argsRedacted); see reviewedArgs.
      evaluatedPayload: true,
      meta: true,
      userId: true,
      connectionId: true,
      errorCode: true,
      executionId: true,
    },
  },
} satisfies Prisma.ApprovalInclude;

type InboxRow = Approval & Prisma.ApprovalGetPayload<{ include: typeof INCLUDE }>;

function inboxStatus(row: Approval, now: Date): InboxStatus {
  if (row.status === ApprovalStatus.PENDING) {
    return row.expiresAt && row.expiresAt > now ? "pending" : "expired";
  }
  // The gateway itself denies approvals nobody answered in time.
  if (row.status === ApprovalStatus.DENIED && row.decidedVia === ApprovalDecidedVia.SYSTEM) return "expired";
  return row.status === ApprovalStatus.APPROVED ? "approved" : "denied";
}

interface People {
  emails: Map<string, string>;
  mailboxes: Map<string, string>;
  verifiedDomains: string[];
}

/** The portal users and Gmail mailboxes the rows point at, and the tenant's verified domains. */
async function loadPeople(tenantId: string, rows: InboxRow[]): Promise<People> {
  const userIds = new Set<string>();
  const connectionIds = new Set<string>();
  for (const row of rows) {
    if (row.toolCall?.userId) userIds.add(row.toolCall.userId);
    if (row.decidedByUserId) userIds.add(row.decidedByUserId);
    if (row.toolCall?.connectionId) connectionIds.add(row.toolCall.connectionId);
  }
  const [users, connections, tenant] = await Promise.all([
    userIds.size
      ? prisma.portalUser.findMany({
          // Only users of this tenant, even though the ids came from this tenant's rows.
          where: { id: { in: [...userIds] }, memberships: { some: { tenantId } } },
          select: { id: true, email: true },
        })
      : [],
    connectionIds.size
      ? prisma.connection.findMany({
          where: { id: { in: [...connectionIds] }, tenantId },
          select: { id: true, externalEmail: true },
        })
      : [],
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { verifiedDomains: true } }),
  ]);
  return {
    emails: new Map(users.map((user) => [user.id, user.email])),
    mailboxes: new Map(connections.map((connection) => [connection.id, connection.externalEmail])),
    verifiedDomains: tenant?.verifiedDomains ?? [],
  };
}

interface InboxItem {
  id: string;
  tool_call_id: string;
  status: InboxStatus;
  action: { id: string; title: string; connector_id: string | null };
  agent: { id: string; name: string };
  user: { id: string; email: string | null } | null;
  mailbox: string | null;
  summary: string;
  flags: ApprovalFlag[];
  reason: string | null;
  created_at: string;
  expires_at: string | null;
  decided_at: string | null;
  decided_by: { user_id: string; email: string | null } | null;
  decided_via: "dashboard" | "slack" | "system" | null;
  outcome: string;
  /** "admin": a reviewer decides; "self": the person asked to confirm their own call, so only they decide. */
  imposed_by: "admin" | "self";
  /** Whether this caller may approve or deny it (decide() checks the same). */
  can_decide: boolean;
  /** The run its call was labeled with by the MCP client (client-chosen, for grouping); null if none. */
  execution_id: string | null;
}

interface Decider {
  role: MembershipRole;
  userId: string | null;
  /** Whether a REVIEWER or ADMIN other than this caller is in the workspace (see decisionRefusal). */
  anotherReviewer: boolean;
}

/** The policy that asked for approval, from ToolCall.meta.decision (executeAction). */
function policyIdentifierOf(meta: Prisma.JsonValue | null): string | null {
  const decision = meta && typeof meta === "object" && !Array.isArray(meta) ? meta.decision : null;
  const identifier =
    decision && typeof decision === "object" && !Array.isArray(decision) ? decision.policyIdentifier : null;
  return typeof identifier === "string" ? identifier : null;
}

/** The call's args, bounded, for rows saved before approvals kept their own copy (argsRedacted). */
async function loadMissingArgs(tenantId: string, rows: InboxRow[]): Promise<Map<string, unknown>> {
  const callIds = rows.filter((row) => row.argsRedacted === null && row.toolCall).map((row) => row.toolCall!.id);
  if (callIds.length === 0) return new Map();
  const calls = await prisma.toolCall.findMany({
    where: { id: { in: callIds }, tenantId },
    select: { id: true, args: true },
  });
  return new Map(calls.map((call) => [call.id, boundForStorage(call.args)]));
}

/** The args the reviewer is shown: the bounded copy kept on the approval, else the call's. */
const reviewedArgs = (row: InboxRow, missingArgs: Map<string, unknown>) =>
  row.argsRedacted ?? (row.toolCall ? missingArgs.get(row.toolCall.id) : undefined) ?? {};

function toItem(
  row: InboxRow,
  people: People,
  missingArgs: Map<string, unknown>,
  now: Date,
  decider: Decider,
): InboxItem {
  const call = row.toolCall!;
  const actionId = call.actionId ?? row.toolId;
  const { title, summary, flags } = summarizeAction(
    actionId,
    reviewedArgs(row, missingArgs),
    storedDerivedFacts(call.evaluatedPayload),
    people.verifiedDomains,
    storedTarget(call.evaluatedPayload),
  );
  return {
    id: row.id,
    tool_call_id: call.id,
    status: inboxStatus(row, now),
    action: { id: actionId, title, connector_id: connectorRegistry.findAction(actionId)?.connectorId ?? null },
    agent: { id: row.agent.id, name: row.agent.name ?? "Unnamed agent" },
    user: call.userId ? { id: call.userId, email: people.emails.get(call.userId) ?? null } : null,
    mailbox: call.connectionId ? (people.mailboxes.get(call.connectionId) ?? null) : null,
    summary,
    flags,
    reason: reviewReason(row.reason, policyIdentifierOf(call.meta), title),
    created_at: row.createdAt.toISOString(),
    expires_at: row.expiresAt?.toISOString() ?? null,
    decided_at: row.decidedAt?.toISOString() ?? null,
    decided_by: row.decidedByUserId
      ? { user_id: row.decidedByUserId, email: people.emails.get(row.decidedByUserId) ?? null }
      : null,
    decided_via: row.decidedVia ? DECIDED_VIA[row.decidedVia] : null,
    outcome: call.status.toLowerCase(),
    imposed_by: row.imposedBy === PermissionLayer.SELF ? "self" : "admin",
    can_decide:
      decisionRefusal({ imposedBy: row.imposedBy, requesterUserId: call.userId }, decider, decider.anotherReviewer) ===
      null,
    execution_id: call.executionId,
  };
}

async function deciderOf(tenant: ReturnType<typeof tenantOf>): Promise<Decider> {
  const userId = tenant.actor.kind === "root" ? null : tenant.actor.userId;
  return { role: tenant.role, userId, anotherReviewer: await hasAnotherReviewer(prisma, tenant.id, userId) };
}

const router = express.Router();

router.get(
  "/v1/dashboard/approvals",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const query = listQuerySchema.parse(req.query);
    const now = new Date();

    const [rows, pendingCount] = await Promise.all([
      prisma.approval.findMany({
        where: query.status === "pending" ? pendingApprovalsWhere(tenant.id, now) : decidedWhere(tenant.id, now),
        include: INCLUDE,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: query.limit,
      }),
      prisma.approval.count({ where: pendingApprovalsWhere(tenant.id, now) }),
    ]);
    const [people, missingArgs, decider] = await Promise.all([
      loadPeople(tenant.id, rows),
      loadMissingArgs(tenant.id, rows),
      deciderOf(tenant),
    ]);

    res.json({
      can_decide: hasTenantRole(tenant.role, "REVIEWER"),
      pending_count: pendingCount,
      approvals: rows.map((row) => toItem(row, people, missingArgs, now, decider)),
    });
  }),
);

router.get(
  "/v1/dashboard/approvals/:approvalId",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const now = new Date();
    const row = await prisma.approval.findFirst({
      where: { ...inboxApprovalsWhere(tenant.id), id: req.params.approvalId },
      include: INCLUDE,
    });
    if (!row) {
      throw new HttpError(404, "approval_not_found", "Approval not found for this tenant.");
    }
    const [people, missingArgs, decider] = await Promise.all([
      loadPeople(tenant.id, [row]),
      loadMissingArgs(tenant.id, [row]),
      deciderOf(tenant),
    ]);

    res.json({
      can_decide: hasTenantRole(tenant.role, "REVIEWER"),
      approval: {
        ...toItem(row, people, missingArgs, now, decider),
        args: argsForReview(reviewedArgs(row, missingArgs)),
        args_hash: row.argsHash,
        derived: storedDerivedFacts(row.toolCall?.evaluatedPayload) ?? {},
        // What the decision covered, with an omitted branch resolved ({ repo, branch }); null if none.
        target: storedTarget(row.toolCall?.evaluatedPayload),
      },
    });
  }),
);

const runDecisionSchema = z
  .object({ approval_ids: z.array(idSchema).min(1).max(MAX_RUN_APPROVALS) })
  .strict("Unknown fields are not allowed");

/**
 * Approves or denies the given approvals of one run, each through decide() (approvals/decideRun.ts).
 * 200 with a result per approval: approved / denied, or skipped with decide()'s error (already
 * decided, expired, not this caller's to decide). 404 if any id is not in this tenant and 400 if
 * they are not one run; then nothing is decided. Any member may call it, as with one approval:
 * decide() refuses whoever may not decide each one, and a caller refused for all of them gets that 403.
 */
function runDecisionRoute(decision: ApprovalDecision) {
  return asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const body = runDecisionSchema.parse(req.body);
    const results = await decideRun(
      {
        tenantId: tenant.id,
        approvalIds: body.approval_ids,
        decision,
        reviewer: { role: tenant.role, actor: tenant.actor },
        via: "dashboard",
      },
      { onDecided: ({ toolCall }) => sendDecisionWebhook(decision, toolCall), log: logger },
    );
    const decided = results.filter((result) => result.outcome !== "skipped").length;
    res.json({
      decision,
      decided,
      skipped: results.length - decided,
      results: results.map((result) => ({
        approval_id: result.approvalId,
        tool_call_id: result.toolCallId,
        outcome: result.outcome,
        ...(result.outcome === "skipped" ? { error: result.error } : {}),
      })),
    });
  });
}

// Approving runs nothing here: each call's held request (or gatepoint_await_approval) claims and
// runs it, at most once (approvals/execute.ts).
router.post(
  "/v1/dashboard/approvals/run/approve",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  runDecisionRoute("approved"),
);

router.post(
  "/v1/dashboard/approvals/run/deny",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  runDecisionRoute("denied"),
);

export { router as dashboardApprovalRoutes };
