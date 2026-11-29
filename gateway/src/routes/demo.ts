// The hosted demo's visitor routes (DEMO_MODE=true; 404 otherwise). See src/demo/invitations.ts.
//
// - GET /v1/demo/mode: 200 on a demo gateway (404 otherwise, like every route here). Public: the
//   consent screen asks it when it finds no session, to explain demo sign-in instead of offering
//   sign-in methods the demo does not have.
// - POST /v1/demo/invitations/status { invitation, browser_key? }: what the welcome page should
//   offer (start, resume, or a recovery message). Reads only; never claims.
// - POST /v1/demo/redeem { invitation, browser_key, client }: claims the invitation (or resumes the
//   demo this browser claimed) and signs the browser in with the usual portal session and CSRF
//   cookies. The secret travels in the JSON body, never in a URL.
// - GET /v1/demo/current: the signed-in visitor's demo (which client they picked, when it ends).
// - GET /v1/demo/progress: the guided setup page's state: whether the visitor's chat app has
//   connected (observed MCP use, verified client identity) and their invoice forward's outcome.
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { getConfig } from "../config";
import { cookieSecure } from "../env";
import {
  DEMO_CLIENTS,
  demoForTenant,
  demoHoursOf,
  findInvitation,
  invitationNotFound,
  redeemInvitation,
  stateOf,
  BROWSER_KEY_PATTERN,
} from "../demo/invitations";
import { asyncHandler } from "../lib/asyncHandler";
import { HttpError } from "../lib/errors";
import { authenticateRootAdmin } from "../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../middleware/requireTenantRole";
import { pendingApprovalsWhere } from "../approvals/pending";
import { demoProgress } from "../demo/progress";
import { oauthUrlsFrom } from "../oauth/urls";
import { prisma } from "../prisma";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../services/auditLog";
import { createPortalSession } from "../utils/session";
import { setPortalSessionCookies } from "../utils/sessionCookie";
import { MembershipRole } from "@prisma/client";

const invitationField = z.string().min(1).max(256);
const browserKeyField = z.string().regex(BROWSER_KEY_PATTERN, "browser_key must be 32 to 128 base64url characters.");

const statusSchema = z
  .object({ invitation: invitationField, browser_key: browserKeyField.optional() })
  .strict("Unknown fields are not allowed");

const redeemSchema = z
  .object({ invitation: invitationField, browser_key: browserKeyField, client: z.enum(DEMO_CLIENTS) })
  .strict("Unknown fields are not allowed");

/**
 * 404 unless this gateway runs the hosted demo, so ordinary deployments expose nothing here. The
 * first middleware of every route, ahead of authentication, so a signed-out request gets 404 too.
 */
function requireDemoMode(_req: Request, _res: Response, next: NextFunction): void {
  next(getConfig().demo.enabled ? undefined : new HttpError(404, "not_found", "Not found."));
}

/** The signed-in workspace's demo, or 404 when the workspace is not a demo workspace. */
async function requireDemoWorkspace(tenantId: string) {
  const demo = await demoForTenant(tenantId);
  if (!demo || !demo.expiresAt) {
    throw new HttpError(404, "not_a_demo", "This workspace is not a demo workspace.");
  }
  return { client: demo.client, expiresAt: demo.expiresAt };
}

/** The public MCP URL: the same value as `resource` in /.well-known/oauth-protected-resource/mcp. */
const mcpUrl = (): string => oauthUrlsFrom(getConfig()).resource.href;

const router = express.Router();

router.get("/v1/demo/mode", requireDemoMode, (_req, res) => {
  res.json({ demo: true });
});

router.post(
  "/v1/demo/invitations/status",
  requireDemoMode,
  asyncHandler(async (req, res) => {
    const payload = statusSchema.parse(req.body ?? {});
    const row = await findInvitation(payload.invitation);
    if (!row) throw invitationNotFound();
    const state = stateOf(row, payload.browser_key);
    res.json({
      state,
      client: state === "claimed_here" ? row.client : null,
      redeem_by: row.redeemBy.toISOString(),
      // How long the demo lasts once started, for the welcome page.
      demo_hours: demoHoursOf(row),
    });
  }),
);

router.post(
  "/v1/demo/redeem",
  requireDemoMode,
  asyncHandler(async (req, res) => {
    const payload = redeemSchema.parse(req.body ?? {});
    const demo = await redeemInvitation({
      secret: payload.invitation,
      browserKey: payload.browser_key,
      client: payload.client,
    });
    const session = await createPortalSession({
      tenantId: demo.tenantId,
      userId: demo.userId,
      role: MembershipRole.ADMIN,
      notAfter: demo.expiresAt,
    });
    setPortalSessionCookies(req, res, session, cookieSecure);
    // The invitation id, never its secret.
    logAuditEventAsync(
      AUDIT_EVENTS.DEMO_INVITATION_REDEEMED,
      {
        tenantId: demo.tenantId,
        userId: demo.userId,
        success: true,
        metadata: { invitationId: demo.invitationId, status: demo.status, client: demo.client },
      },
      extractAuditContext(req),
    );
    const [tenant, user] = await Promise.all([
      prisma.tenant.findUniqueOrThrow({ where: { id: demo.tenantId }, select: { name: true } }),
      prisma.portalUser.findUniqueOrThrow({ where: { id: demo.userId }, select: { email: true, displayName: true } }),
    ]);
    res.status(demo.status === "created" ? 201 : 200).json({
      status: demo.status,
      client: demo.client,
      tenant_id: demo.tenantId,
      tenant_name: tenant.name,
      email: user.email,
      name: user.displayName,
      demo_expires_at: demo.expiresAt.toISOString(),
      session_expires_at: session.expiresAt.toISOString(),
    });
  }),
);

router.get(
  "/v1/demo/current",
  requireDemoMode,
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const demo = await requireDemoWorkspace(tenant.id);
    res.json({
      client: demo.client,
      demo_expires_at: demo.expiresAt.toISOString(),
      mcp_url: mcpUrl(),
    });
  }),
);

router.get(
  "/v1/demo/progress",
  requireDemoMode,
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    if (tenant.actor.kind !== "session") throw new HttpError(403, "insufficient_role", "Sign in to the demo.");
    const demo = await requireDemoWorkspace(tenant.id);
    const [progress, pendingApprovals] = await Promise.all([
      demoProgress(tenant.id, tenant.actor.userId),
      // For the shell's "waiting for you" badge, which the guide keeps current (as the inbox does).
      prisma.approval.count({ where: pendingApprovalsWhere(tenant.id, new Date()) }),
    ]);
    const { connection, forward } = progress;
    res.json({
      chosen_client: demo.client,
      demo_expires_at: demo.expiresAt.toISOString(),
      mcp_url: mcpUrl(),
      pending_approvals: pendingApprovals,
      connection: {
        state: connection.state,
        client: connection.client,
        agent: connection.agent,
      },
      forward: forward && {
        tool_call_id: forward.toolCallId,
        approval_id: forward.approvalId,
        agent_id: forward.agentId,
        status: forward.status,
        blocked_reason: forward.blockedReason,
        recipients: forward.recipients,
        external: forward.external,
        message: forward.message,
        created_at: forward.createdAt.toISOString(),
        decided_at: forward.decidedAt?.toISOString() ?? null,
        client: forward.client,
        in_outbox: forward.inOutbox,
        others_waiting: forward.othersWaiting,
        others_sent: forward.othersSent,
        prompt_invoice: forward.promptInvoice,
      },
    });
  }),
);

export { router as demoRoutes };
