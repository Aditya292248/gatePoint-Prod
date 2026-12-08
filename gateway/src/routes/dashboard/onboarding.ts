// GET /v1/dashboard/onboarding: the signed-in user's first-run state, read-only. The web app's
// Home checklist and Connect page read it: the /mcp URL people paste into ChatGPT or Claude,
// whether the user has an ACTIVE connection for each connector the gateway runs, and whether an MCP
// client (OAuth consent or a header token) has called /mcp with a live grant of theirs, and its name.
// A client can connect before any account is: Overview then says it has no tools yet.
import express from "express";
import { ConnectionStatus } from "@prisma/client";

import { getConfig } from "../../config";
import { connectionKeys, connectorsServedBy } from "../../connections/match";
import { connectAvailable } from "../../connections/providers";
import { HttpError } from "../../lib/errors";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { oauthUrlsFrom } from "../../oauth/urls";
import { connectorRegistry } from "../../pipeline/connectors";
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

    const [connections, grant] = await Promise.all([
      prisma.connection.findMany({
        where: {
          tenantId: tenant.id,
          userId: actor.userId,
          connectorId: { in: connectionKeys() },
          status: ConnectionStatus.ACTIVE,
        },
        // Newest first, as tool calls pick (pipeline/executeAction.ts selectConnection).
        orderBy: { createdAt: "desc" },
        select: { connectorId: true, grantedScopes: true, externalEmail: true },
      }),
      prisma.agentUserGrant.findFirst({
        // lastUsedAt is set when a client calls /mcp with the grant (mcp/auth.ts). Consent creates the
        // grant before the client swaps its code, so an abandoned sign-in leaves it null.
        where: { tenantId: tenant.id, userId: actor.userId, revokedAt: null, lastUsedAt: { not: null } },
        // The most recently used client names the Overview notice ("Claude is connected…").
        orderBy: { lastUsedAt: "desc" },
        select: { oauthClient: { select: { name: true } }, agent: { select: { name: true } } },
      }),
    ]);

    res.json({
      // The same value as `resource` in /.well-known/oauth-protected-resource/mcp.
      mcp_url: oauthUrlsFrom(config).resource.href,
      // One entry per connector the gateway runs, in registry order.
      connectors: connectorRegistry.manifests.map((manifest) => {
        const connection = connections.find((row) => connectorsServedBy(row).includes(manifest.id));
        return {
          connector_id: manifest.id,
          name: manifest.name,
          connected: Boolean(connection),
          email: connection?.externalEmail ?? null,
          // This gateway can run the connector's "Connect" flow (its provider's client and a vault key).
          can_connect: manifest.connect ? connectAvailable(manifest.connect.provider) : false,
        };
      }),
      // name: the OAuth client's own name ("Claude"), or the agent's for a header-token grant.
      client: grant ? { connected: true, name: grant.oauthClient?.name ?? grant.agent.name } : { connected: false },
    });
  }),
);

export { router as dashboardOnboardingRoutes };
