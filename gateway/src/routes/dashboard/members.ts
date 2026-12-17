// /v1/dashboard/members and /v1/dashboard/invites: who is in the workspace, and inviting more people.
//
// Any member can list the members. Only ADMINs see and manage invitations, change roles and remove
// members. A workspace always keeps at least one ADMIN.
//
// Removing a member deletes their membership: their portal sessions and personal access tokens are
// refused from the next request (not_a_member), and their agent grants are deleted with their OAuth
// codes and tokens (ON DELETE CASCADE). In the same transaction their calls waiting for a reviewer,
// or approved but not run yet, are denied and logged, and their person rows and own settings are
// removed (policies/layerCells.ts).
import express from "express";
import {
  ApprovalDecidedVia,
  ApprovalKind,
  ApprovalStatus,
  MembershipRole,
  ToolCallStatus,
  type Prisma,
  type WorkspaceInvite,
} from "@prisma/client";
import { z } from "zod";

import { APPROVAL_CHANNEL } from "../../approvals/listener";
import { appendDecision, CHAIN_TX_OPTIONS } from "../../audit/chain";
import { getConfig } from "../../config";
import { asyncHandler } from "../../lib/asyncHandler";
import { HttpError } from "../../lib/errors";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { retireMemberPermissions } from "../../policies/layerCells";
import { isSignupAllowed } from "../../portal/signupGate";
import {
  DEFAULT_WORKSPACE_INVITE_TTL_DAYS,
  MAX_WORKSPACE_INVITE_TTL_DAYS,
  createWorkspaceInvite,
  inviteStatus,
  resendWorkspaceInvite,
  revokeWorkspaceInvite,
  workspaceInviteEmail,
  workspaceInviteLink,
} from "../../portal/workspaceInvites";
import { prisma } from "../../prisma";
import { emailConfigured, sendEmail } from "../../services/email";
import { logger } from "../../lib/logger";
import { normalizeAccountEmail } from "../../utils/accountEmail";
import { signedInUser } from "./shared";

const MEMBER_REMOVED = {
  code: "member_removed",
  message: "The person this call was made for was removed from the workspace, so it did not run.",
};

const roleSchema = z.nativeEnum(MembershipRole);
const ttlSchema = z.number().int().min(1).max(MAX_WORKSPACE_INVITE_TTL_DAYS).default(DEFAULT_WORKSPACE_INVITE_TTL_DAYS);

const inviteSchema = z
  .object({
    email: z.string().email("A valid email address is required"),
    role: roleSchema.default(MembershipRole.VIEWER),
    expires_in_days: ttlSchema,
  })
  .strict("Unknown fields are not allowed");

const resendSchema = z.object({ expires_in_days: ttlSchema }).strict("Unknown fields are not allowed");

const roleChangeSchema = z.object({ role: roleSchema }).strict("Unknown fields are not allowed");

function inviteJson(invite: WorkspaceInvite, now: Date) {
  return {
    id: invite.id,
    email: invite.email,
    role: invite.role,
    status: inviteStatus(invite, now),
    invited_by_user_id: invite.invitedByUserId,
    created_at: invite.createdAt.toISOString(),
    sent_at: invite.sentAt.toISOString(),
    expires_at: invite.expiresAt.toISOString(),
    accepted_at: invite.acceptedAt?.toISOString() ?? null,
    revoked_at: invite.revokedAt?.toISOString() ?? null,
  };
}

type Issued = { invite: WorkspaceInvite; secret: string };
type Sender = { tenantName: string; inviterName: string };

/**
 * Invitation emails (new and resent) a workspace sends in a day; past it, admins send the links
 * themselves. Anyone can get a workspace by signing up, so without a cap one could mail anyone, at
 * will, from the gateway's sending domain.
 */
const MAX_INVITE_EMAILS_PER_DAY = 50;
const DAY_MS = 24 * 60 * 60_000;

/** Read before the invitation is created, so a failure here cannot lose its one-time link. */
async function inviteSender(tenantId: string, userId: string): Promise<Sender> {
  const [tenant, inviter] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } }),
    prisma.portalUser.findUniqueOrThrow({ where: { id: userId }, select: { displayName: true, email: true } }),
  ]);
  return { tenantName: tenant.name, inviterName: inviter.displayName ?? inviter.email };
}

/**
 * Emails the invitation's link to the invited address. False when it did not go out: sending is not
 * configured (the email is logged instead), the workspace reached its daily cap, or sending failed,
 * so the admin sends the link themselves.
 */
async function emailInvite(issued: Issued, link: string, sender: Sender, now: Date): Promise<boolean> {
  try {
    // Counts this invitation's own audit row, written in the transaction that issued it.
    const sentToday = await prisma.auditLog.count({
      where: {
        tenantId: issued.invite.tenantId,
        eventType: { in: ["member.invited", "member.invite_resent"] },
        timestamp: { gt: new Date(now.getTime() - DAY_MS) },
      },
    });
    if (sentToday > MAX_INVITE_EMAILS_PER_DAY) {
      logger.warn({ inviteId: issued.invite.id }, "Invitation not emailed: this workspace's daily cap is reached");
      return false;
    }
    await sendEmail(workspaceInviteEmail({ invite: issued.invite, link, ...sender }));
  } catch (err) {
    logger.error({ err, inviteId: issued.invite.id }, "Emailing a workspace invitation failed");
    return false;
  }
  return emailConfigured();
}

/** The link is also returned once (creating or resending): only its hash is stored. */
async function issuedJson(issued: Issued, now: Date, sender: Sender) {
  const link = workspaceInviteLink(getConfig().webAppUrl, issued.secret, issued.invite.email);
  return {
    invite: inviteJson(issued.invite, now),
    link,
    email_sent: await emailInvite(issued, link, sender, now),
  };
}

async function membershipOr404(db: Prisma.TransactionClient, tenantId: string, userId: string) {
  const membership = await db.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId } } });
  if (!membership) throw new HttpError(404, "member_not_found", "This person is not a member of this workspace.");
  return membership;
}

/** 409 when the change would leave the workspace without an ADMIN. Locks the admins until commit. */
async function assertAnotherAdmin(db: Prisma.TransactionClient, tenantId: string, userId: string) {
  const admins = await db.$queryRaw<Array<{ userId: string }>>`
    SELECT "userId" FROM "TenantMembership"
    WHERE "tenantId" = ${tenantId} AND "role" = 'ADMIN'::"MembershipRole"
    FOR UPDATE`;
  if (!admins.some((admin) => admin.userId !== userId)) {
    throw new HttpError(409, "last_admin", "A workspace needs at least one admin. Make someone else an admin first.");
  }
}

const router = express.Router();

router.get(
  "/v1/dashboard/members",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const memberships = await prisma.tenantMembership.findMany({
      where: { tenantId: tenant.id },
      include: { user: { select: { id: true, email: true, displayName: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    res.json({
      can_manage: tenant.role === MembershipRole.ADMIN && tenant.actor.kind !== "root",
      you: tenant.actor.userId ?? null,
      members: memberships.map((membership) => ({
        user_id: membership.userId,
        email: membership.user.email,
        name: membership.user.displayName,
        role: membership.role,
        joined_at: membership.createdAt.toISOString(),
      })),
    });
  }),
);

router.patch(
  "/v1/dashboard/members/:userId",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const actorId = signedInUser(tenant, "Changing a role");
    const { role } = roleChangeSchema.parse(req.body ?? {});
    const { userId } = req.params;

    const updated = await prisma.$transaction(async (tx) => {
      const membership = await membershipOr404(tx, tenant.id, userId);
      if (membership.role === MembershipRole.ADMIN && role !== MembershipRole.ADMIN) {
        await assertAnotherAdmin(tx, tenant.id, userId);
      }
      const row = await tx.tenantMembership.update({ where: { id: membership.id }, data: { role } });
      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          userId: actorId,
          eventType: "member.role_changed",
          success: true,
          metadata: { memberUserId: userId, oldRole: membership.role, newRole: role },
        },
      });
      return row;
    });
    res.json({ member: { user_id: updated.userId, role: updated.role } });
  }),
);

router.delete(
  "/v1/dashboard/members/:userId",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const actorId = signedInUser(tenant, "Removing a member");
    const { userId } = req.params;
    const now = new Date();

    const result = await prisma.$transaction(async (tx) => {
      const membership = await membershipOr404(tx, tenant.id, userId);
      if (membership.role === MembershipRole.ADMIN) await assertAnotherAdmin(tx, tenant.id, userId);

      // Their calls still waiting on a reviewer: denied, logged, and the held caller woken.
      const pending = await tx.approval.findMany({
        where: {
          tenantId: tenant.id,
          kind: ApprovalKind.PRE_EXECUTION,
          status: ApprovalStatus.PENDING,
          toolCall: { userId },
        },
        select: { id: true, toolCallId: true, argsHash: true },
      });
      let approvalsDenied = 0;
      for (const approval of pending) {
        const { count } = await tx.approval.updateMany({
          where: { id: approval.id, status: ApprovalStatus.PENDING },
          data: { status: ApprovalStatus.DENIED, decidedVia: ApprovalDecidedVia.SYSTEM, decidedAt: now },
        });
        if (count === 0) continue;
        approvalsDenied += 1;
        await appendDecision(tx, {
          tenantId: tenant.id,
          kind: "approval.decided",
          payload: {
            toolCallId: approval.toolCallId,
            approvalId: approval.id,
            decision: "denied",
            reason: MEMBER_REMOVED.code,
            decidedVia: "system",
            actorKind: "system",
            decidedByUserId: null,
            argsHash: approval.argsHash,
          },
        });
        await tx.$executeRaw`SELECT pg_notify(${APPROVAL_CHANNEL}, ${approval.id})`;
      }
      // Waiting, or approved but not claimed yet: neither runs now (execute claims only APPROVED).
      const calls = await tx.toolCall.updateMany({
        where: {
          tenantId: tenant.id,
          userId,
          status: { in: [ToolCallStatus.APPROVAL_PENDING, ToolCallStatus.APPROVED] },
        },
        data: {
          status: ToolCallStatus.DENIED,
          errorCode: MEMBER_REMOVED.code,
          errorMessage: MEMBER_REMOVED.message,
          completedAt: now,
        },
      });

      const permissions = await retireMemberPermissions(tx, tenant.id, userId);
      const grants = await tx.agentUserGrant.count({ where: { membershipId: membership.id, revokedAt: null } });
      // Deleting the membership ends the sessions and tokens issued under it and deletes its grants.
      await tx.tenantMembership.delete({ where: { id: membership.id } });
      const summary = {
        approvalsDenied,
        callsDenied: calls.count,
        grantsRevoked: grants,
        permissionsRemoved: permissions.cellsDeleted,
      };
      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          userId: actorId,
          eventType: "member.removed",
          success: true,
          metadata: { memberUserId: userId, role: membership.role, ...summary },
        },
      });
      return summary;
    }, CHAIN_TX_OPTIONS);

    res.json({
      removed: {
        user_id: userId,
        grants_revoked: result.grantsRevoked,
        approvals_denied: result.approvalsDenied,
        calls_denied: result.callsDenied,
        permissions_removed: result.permissionsRemoved,
      },
    });
  }),
);

router.get(
  "/v1/dashboard/invites",
  authenticateRootAdmin,
  requireTenantRole("ADMIN"),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const now = new Date();
    const invites = await prisma.workspaceInvite.findMany({
      where: { tenantId: tenant.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 200,
    });
    res.json({ invites: invites.map((invite) => inviteJson(invite, now)) });
  }),
);

router.post(
  "/v1/dashboard/invites",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const actorId = signedInUser(tenant, "Inviting someone");
    const payload = inviteSchema.parse(req.body ?? {});
    const email = normalizeAccountEmail(payload.email);
    // Accepting may create an account, which the sign-up allow-list decides; an invitation for an
    // address it refuses could never be used.
    if (!isSignupAllowed(email)) {
      throw new HttpError(
        400,
        "signup_not_allowed",
        "This Gatepoint does not accept sign-ups from this address, so it cannot be invited.",
      );
    }
    const sender = await inviteSender(tenant.id, actorId);
    const now = new Date();
    const issued = await prisma.$transaction(async (tx) => {
      const created = await createWorkspaceInvite(
        tx,
        { tenantId: tenant.id, email, role: payload.role, invitedByUserId: actorId, ttlDays: payload.expires_in_days },
        now,
      );
      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          userId: actorId,
          eventType: "member.invited",
          success: true,
          metadata: { inviteId: created.invite.id, email, role: payload.role },
        },
      });
      return created;
    });
    res.status(201).json(await issuedJson(issued, now, sender));
  }),
);

router.post(
  "/v1/dashboard/invites/:inviteId/resend",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const actorId = signedInUser(tenant, "Resending an invitation");
    const payload = resendSchema.parse(req.body ?? {});
    const sender = await inviteSender(tenant.id, actorId);
    const now = new Date();
    const issued = await prisma.$transaction(async (tx) => {
      const resent = await resendWorkspaceInvite(tx, tenant.id, req.params.inviteId, payload.expires_in_days, now);
      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          userId: actorId,
          eventType: "member.invite_resent",
          success: true,
          metadata: { inviteId: resent.invite.id, email: resent.invite.email },
        },
      });
      return resent;
    });
    res.json(await issuedJson(issued, now, sender));
  }),
);

router.delete(
  "/v1/dashboard/invites/:inviteId",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const actorId = signedInUser(tenant, "Revoking an invitation");
    const now = new Date();
    const revoked = await prisma.$transaction(async (tx) => {
      const invite = await revokeWorkspaceInvite(tx, tenant.id, req.params.inviteId, now);
      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          userId: actorId,
          eventType: "member.invite_revoked",
          success: true,
          metadata: { inviteId: invite.id, email: invite.email },
        },
      });
      return invite;
    });
    res.json({ invite: inviteJson(revoked, now) });
  }),
);

export { router as dashboardMemberRoutes };
