// /v1/oauth/consent/:requestId: the JSON API behind the web app's consent screen
// (WEB_APP_URL/connect/consent?request=<id>, where /authorize sends the browser).
//
// Both routes need a signed-in user (the portal session; with the gp_session cookie, POST also
// needs the X-CSRF-Token header). Without a session they answer 401 and the page signs the
// user in first. A request belongs to the first user who opens it (oauth/consent.ts).
//
// GET  -> what the client asks for: client, workspace, tools with risk tier, and each connector's account.
// POST { decision: "approve" | "deny" } -> { redirect_to }: the page sends the browser there.
import express, { type Response } from "express";
import { z } from "zod";

import { asyncHandler } from "../../lib/asyncHandler";
import { HttpError } from "../../lib/errors";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import {
  claimAuthorizationRequest,
  decideAuthorizationRequest,
  describeAuthorizationRequest,
} from "../../oauth/consent";
import { extractAuditContext } from "../../services/auditLog";

const router = express.Router();

const decisionSchema = z.object({ decision: z.enum(["approve", "deny"]) });

function actorOf(req: express.Request) {
  const tenant = tenantOf(req);
  if (tenant.actor.kind === "root") {
    throw new HttpError(403, "insufficient_role", "Authorizing an app needs a signed-in user.");
  }
  return { tenantId: tenant.id, userId: tenant.actor.userId };
}

const noStore = (res: Response) => res.setHeader("Cache-Control", "no-store");

router.get(
  "/v1/oauth/consent/:requestId",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const actor = actorOf(req);
    const request = await claimAuthorizationRequest(req.params.requestId, actor);
    noStore(res);
    res.json(await describeAuthorizationRequest(request, actor));
  }),
);

router.post(
  "/v1/oauth/consent/:requestId",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const actor = actorOf(req);
    const { decision } = decisionSchema.parse(req.body);
    const outcome = await decideAuthorizationRequest(req.params.requestId, actor, decision, extractAuditContext(req));
    noStore(res);
    res.json({
      decision,
      redirect_to: outcome.redirectTo,
      ...(outcome.agentId ? { agent_id: outcome.agentId, grant_id: outcome.grantId } : {}),
    });
  }),
);

export { router as oauthConsentRoutes };
