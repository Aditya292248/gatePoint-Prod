// GET /v1/dashboard/onboarding: the signed-in user's first-run state, read-only. The web app's
// Home checklist and Connect page read it: the /mcp URL people paste into ChatGPT or Claude,
// whether the user has an ACTIVE Gmail connection, and whether an MCP client (OAuth consent or
// a header token) has called /mcp with a live grant of theirs.
import express from "express";
import { ConnectionStatus } from "@prisma/client";

import { getConfig } from "../../config";
import { GMAIL_CONNECTOR_ID } from "../../connections/google";
import { connectAvailable } from "../../connections/providers";
import { HttpError } from "../../lib/errors";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { oauthUrlsFrom } from "../../oauth/urls";
import { prisma } from "../../prisma";

const router = express.Router();

router.get(
  "/v1/dashboard/onboarding",
  authenticateRootAdmin,
  // Onboarding is per person: the root token has no user, and PATs are for CLI agent setup.
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { actor } = tenant;
    if (actor.kind === "root") {
      throw new HttpError(403, "insufficient_role", "Onboarding belongs to a signed-in user.");
    }
    const config = getConfig();

    const [gmail, grant] = await Promise.all([
      prisma.connection.findFirst({
        where: {
          tenantId: tenant.id,
          userId: actor.userId,
          connectorId: GMAIL_CONNECTOR_ID,
          status: ConnectionStatus.ACTIVE,
        },
        // Newest first, as tool calls pick (pipeline/executeAction.ts selectConnection).
        orderBy: { createdAt: "desc" },
        select: { externalEmail: true },
      }),
      prisma.agentUserGrant.findFirst({
        // lastUsedAt is set when a client calls /mcp with the grant (mcp/auth.ts). Consent creates the
        // grant before the client swaps its code, so an abandoned sign-in leaves it null.
        where: { tenantId: tenant.id, userId: actor.userId, revokedAt: null, lastUsedAt: { not: null } },
        select: { id: true },
      }),
    ]);

    res.json({
      // The same value as `resource` in /.well-known/oauth-protected-resource/mcp.
      mcp_url: oauthUrlsFrom(config).resource.href,
      gmail: {
        connected: Boolean(gmail),
        email: gmail?.externalEmail ?? null,
        // This gateway can run "Connect Gmail" (it has a Google OAuth client and a vault key).
        can_connect: connectAvailable("google"),
      },
      client: { connected: Boolean(grant) },
    });
  }),
);

export { router as dashboardOnboardingRoutes };
