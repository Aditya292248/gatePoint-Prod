// /v1/portal/invites/lookup and /v1/portal/invites/accept: opening a workspace invitation link.
//
// lookup (no session): what the link is for (workspace, address, role), so the web app can offer to
// create an account (POST /v1/portal/signup with workspace_invite) or to sign in and accept. POST, so
// the secret never sits in a URL.
// accept (signed in): adds the signed-in user, whose address must be the invited one, to the inviting
// workspace with the invited role, and switches the browser's session to that workspace.
import express from "express";
import { z } from "zod";

import { getConfig } from "../config";
import { asyncHandler } from "../lib/asyncHandler";
import { HttpError } from "../lib/errors";
import { authenticateRootAdmin } from "../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../middleware/requireTenantRole";
import {
  WORKSPACE_INVITE_FIELD_MAX_LENGTH,
  WorkspaceInviteInvalidError,
  claimWorkspaceInvite,
  findUsableWorkspaceInvite,
} from "../portal/workspaceInvites";
import { prisma } from "../prisma";
import { createPortalSession } from "../utils/session";
import { setPortalSessionCookies } from "../utils/sessionCookie";

const bodySchema = z
  .object({ invite: z.string().min(1).max(WORKSPACE_INVITE_FIELD_MAX_LENGTH) })
  .strict("Unknown fields are not allowed");

const router = express.Router();

router.post(
  "/v1/portal/invites/lookup",
  asyncHandler(async (req, res) => {
    const { invite: secret } = bodySchema.parse(req.body ?? {});
    const invite = await findUsableWorkspaceInvite(prisma, secret);
    if (!invite) throw new WorkspaceInviteInvalidError();
    res.json({
      tenant_name: invite.tenant.name,
      email: invite.email,
      role: invite.role,
      expires_at: invite.expiresAt.toISOString(),
    });
  }),
);

router.post(
  "/v1/portal/invites/accept",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const userId = tenant.actor.userId;
    if (!userId) throw new HttpError(403, "forbidden", "Accepting an invitation needs a signed-in user.");
    const { invite: secret } = bodySchema.parse(req.body ?? {});
    const user = await prisma.portalUser.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });

    const joined = await prisma.$transaction(async (tx) => {
      const claimed = await claimWorkspaceInvite(tx, secret, user.email, userId);
      await tx.auditLog.create({
        data: {
          tenantId: claimed.tenant.id,
          userId,
          eventType: "member.joined",
          success: true,
          metadata: {
            inviteId: claimed.invite.id,
            role: claimed.invite.role,
            invitedByUserId: claimed.invite.invitedByUserId,
          },
        },
      });
      return claimed;
    });

    // The browser now works in the workspace it joined; the old session stays valid for the other one.
    const session = await createPortalSession({ tenantId: joined.tenant.id, userId, role: joined.invite.role });
    setPortalSessionCookies(req, res, session, getConfig().cookieSecure);
    res.json({
      tenant_id: joined.tenant.id,
      tenant_name: joined.tenant.name,
      user_id: userId,
      email: user.email,
      role: joined.invite.role,
      expires_at: session.expiresAt.toISOString(),
    });
  }),
);

export { router as portalInviteRoutes };
