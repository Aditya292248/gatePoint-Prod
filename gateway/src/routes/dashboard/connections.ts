// /v1/dashboard/connections: the tenant's user connections (connected Gmail and GitHub accounts).
// Never returns tokens: those are only in the credential vault.
import express from "express";
import { ConnectionStatus, MembershipRole } from "@prisma/client";

import { GITHUB_CONNECTOR_ID, revokeGitHubConnection } from "../../connections/github";
import { revokeConnection } from "../../connections/google";
import { HttpError } from "../../lib/errors";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { prisma } from "../../prisma";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../../services/auditLog";

const router = express.Router();

router.get(
  "/v1/dashboard/connections",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const connections = await prisma.connection.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: "desc" },
      include: { user: { select: { email: true } } },
    });

    res.json({
      connections: connections.map((connection) => ({
        id: connection.id,
        connector_id: connection.connectorId,
        user_id: connection.userId,
        user_email: connection.user.email,
        external_email: connection.externalEmail,
        granted_scopes: connection.grantedScopes,
        status: connection.status,
        last_error: connection.lastError,
        created_at: connection.createdAt.toISOString(),
        updated_at: connection.updatedAt.toISOString(),
        last_used_at: connection.lastUsedAt ? connection.lastUsedAt.toISOString() : null,
      })),
    });
  }),
);

// The connection's owner or a tenant ADMIN (the root token counts as ADMIN). PATs are refused:
// they exist for CLI agent setup, not for managing users' accounts.
router.delete(
  "/v1/dashboard/connections/:connectionId",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["root", "session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const connection = await prisma.connection.findFirst({
      where: { id: req.params.connectionId, tenantId: tenant.id },
    });

    if (!connection) {
      throw new HttpError(404, "connection_not_found", "Connection not found for this tenant.");
    }

    if (tenant.role !== MembershipRole.ADMIN && tenant.actor.userId !== connection.userId) {
      throw new HttpError(403, "insufficient_role", "Only the connection's owner or an ADMIN can disconnect it.");
    }

    if (connection.status === ConnectionStatus.REVOKED) {
      res.json({ revoked: false, status: connection.status });
      return;
    }

    // Each provider revokes its own grant: GitHub's is the app authorization, Google's the refresh token.
    const revoke = connection.connectorId === GITHUB_CONNECTOR_ID ? revokeGitHubConnection : revokeConnection;
    const { upstreamRevoked } = await revoke(connection, req.log, {
      revokedByUserId: tenant.actor.userId ?? null,
    });

    logAuditEventAsync(
      AUDIT_EVENTS.CONNECTION_REVOKED,
      {
        tenantId: tenant.id,
        userId: tenant.actor.userId,
        success: true,
        metadata: {
          connectionId: connection.id,
          connectorId: connection.connectorId,
          ownerUserId: connection.userId,
          upstreamRevoked,
        },
      },
      extractAuditContext(req),
    );

    res.json({ revoked: true, status: ConnectionStatus.REVOKED, upstream_revoked: upstreamRevoked });
  }),
);

export { router as dashboardConnectionRoutes };
