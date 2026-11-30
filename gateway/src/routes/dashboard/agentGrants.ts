// /v1/dashboard/agents/:agentId/grants: a user authorizes an agent to act for them over MCP.
// Creating a grant returns its token (gp_agt_...) once; only its sha256 is stored.
//
// - create: a signed-in user, for themselves (any role: the agent can only use that user's own
//   connections, and the tenant's rules still decide every call);
// - list: your own grants for the agent; an ADMIN (or the root token) sees every user's;
// - revoke: the grant's owner or an ADMIN (or the root token).
import express, { type Request } from "express";
import { MembershipRole, type AgentUserGrant } from "@prisma/client";

import { HttpError } from "../../lib/errors";
import { asyncHandler } from "../../lib/asyncHandler";
import { generateAgentGrantToken } from "../../mcp/grantTokens";
import { MCP_PATH } from "../../mcp/router";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf, type TenantContext } from "../../middleware/requireTenantRole";
import { prisma } from "../../prisma";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../../services/auditLog";
import { membershipIdFor } from "../../utils/membership";

const router = express.Router();

function serializeGrant(grant: AgentUserGrant) {
  return {
    id: grant.id,
    agent_id: grant.agentId,
    user_id: grant.userId,
    token_prefix: grant.tokenPrefix,
    created_at: grant.createdAt.toISOString(),
    last_used_at: grant.lastUsedAt ? grant.lastUsedAt.toISOString() : null,
    revoked_at: grant.revokedAt ? grant.revokedAt.toISOString() : null,
  };
}

async function findAgent(tenant: TenantContext, agentId: string) {
  const agent = await prisma.agent.findFirst({ where: { id: agentId, tenantId: tenant.id }, select: { id: true } });
  if (!agent) {
    throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
  }
  return agent;
}

const seesEveryGrant = (tenant: TenantContext) => tenant.role === MembershipRole.ADMIN;

// Where this gateway serves MCP, as the browser reached it (TRUST_PROXY applies to req.protocol).
function mcpUrlOf(req: Request): string {
  return `${req.protocol}://${req.get("host")}${MCP_PATH}`;
}

router.get(
  "/v1/dashboard/agents/:agentId/grants",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["root", "session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const agent = await findAgent(tenant, req.params.agentId);

    const grants = await prisma.agentUserGrant.findMany({
      where: {
        tenantId: tenant.id,
        agentId: agent.id,
        ...(seesEveryGrant(tenant) ? {} : { userId: tenant.actor.userId }),
      },
      orderBy: { createdAt: "desc" },
    });

    res.json({ grants: grants.map(serializeGrant) });
  }),
);

router.post(
  "/v1/dashboard/agents/:agentId/grants",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { actor } = tenant;
    if (actor.kind === "root") {
      throw new HttpError(403, "insufficient_role", "A grant must belong to a user.");
    }
    const agent = await findAgent(tenant, req.params.agentId);

    const { token, tokenPrefix, tokenHash } = generateAgentGrantToken();
    const grant = await prisma.agentUserGrant.create({
      data: {
        tenantId: tenant.id,
        userId: actor.userId,
        membershipId: await membershipIdFor(tenant.id, actor.userId),
        agentId: agent.id,
        tokenPrefix,
        tokenHash,
      },
    });

    logAuditEventAsync(
      AUDIT_EVENTS.AGENT_GRANT_CREATED,
      {
        tenantId: tenant.id,
        userId: actor.userId,
        agentId: agent.id,
        success: true,
        metadata: { grantId: grant.id, tokenPrefix },
      },
      extractAuditContext(req),
    );

    const mcpUrl = mcpUrlOf(req);
    res.status(201).json({
      grant: serializeGrant(grant),
      // Shown once: only its hash is stored.
      token,
      mcp_url: mcpUrl,
      claude_code_command: `claude mcp add --transport http gatepoint ${mcpUrl} --header "Authorization: Bearer ${token}"`,
    });
  }),
);

router.delete(
  "/v1/dashboard/agents/:agentId/grants/:grantId",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["root", "session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const grant = await prisma.agentUserGrant.findFirst({
      where: { id: req.params.grantId, agentId: req.params.agentId, tenantId: tenant.id },
    });
    if (!grant) {
      throw new HttpError(404, "grant_not_found", "Grant not found for this agent.");
    }
    if (!seesEveryGrant(tenant) && tenant.actor.userId !== grant.userId) {
      throw new HttpError(403, "insufficient_role", "Only the grant's owner or an ADMIN can revoke it.");
    }
    if (grant.revokedAt) {
      res.json({ revoked: false, grant: serializeGrant(grant) });
      return;
    }

    const revoked = await prisma.agentUserGrant.update({
      where: { id: grant.id },
      data: { revokedAt: new Date() },
    });

    logAuditEventAsync(
      AUDIT_EVENTS.AGENT_GRANT_REVOKED,
      {
        tenantId: tenant.id,
        userId: tenant.actor.userId,
        agentId: grant.agentId,
        success: true,
        metadata: { grantId: grant.id, ownerUserId: grant.userId },
      },
      extractAuditContext(req),
    );

    res.json({ revoked: true, grant: serializeGrant(revoked) });
  }),
);

export { router as dashboardAgentGrantRoutes };
