// GET /v1/dashboard/connect-attempts: the signed-in person's "Connect account" attempts that never
// reached the provider's callback (providers/connectStatus.ts), newest per provider. The web UI shows
// a "Connecting <provider> didn't finish" banner for these, with the callback URL to register, since
// the provider's own error page (redirect_uri mismatch and the like) never sends the browser back.
//
// Any member, for their own attempts only; a session only (the root token and PATs never connect).
import express from "express";

import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { prisma } from "../../prisma";
import { unfinishedConnectAttempts } from "../../providers/connectStatus";

const router = express.Router();

router.get(
  "/v1/dashboard/connect-attempts",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    if (tenant.actor.kind === "root") throw new Error("requireTenantRole(session) must run before this handler.");
    const attempts = await unfinishedConnectAttempts(prisma, { tenantId: tenant.id, userId: tenant.actor.userId });
    res.set("Cache-Control", "no-store");
    res.json({
      unfinished: attempts.map((attempt) => ({
        provider: attempt.provider,
        connector_id: attempt.connectorId,
        started_at: attempt.startedAt.toISOString(),
      })),
    });
  }),
);

export { router as dashboardConnectAttemptRoutes };
