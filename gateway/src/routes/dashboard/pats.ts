// /v1/dashboard/personal-access-tokens
import express from "express";
import { z } from "zod";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { generateApiKey, hashApiKey } from "../../utils/security";
import { membershipIdFor } from "../../utils/membership";
import { PAT_PREFIX_LENGTH, revokePersonalAccessToken } from "../../utils/personalAccessToken";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../../services/auditLog";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";

const PAT_DEFAULT_TTL_MINUTES = 60;

const dashboardCreatePersonalAccessTokenSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1, "Token label must be at least 1 character")
      .max(64, "Token label must be at most 64 characters")
      .optional(),
    expires_in_minutes: z
      .number({ invalid_type_error: "expires_in_minutes must be a number" })
      .int("expires_in_minutes must be an integer")
      .min(5, "expires_in_minutes must be at least 5 minutes")
      .max(24 * 60, "expires_in_minutes cannot exceed 24 hours")
      .optional(),
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

router.get(
  "/v1/dashboard/personal-access-tokens",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const tokens = await prisma.portalPersonalAccessToken.findMany({
      where: { tenantId: tenant.id, revokedAt: null },
      orderBy: { createdAt: "desc" },
    });

    res.json({
      tokens: tokens.map((token) => ({
        id: token.id,
        name: token.name,
        prefix: token.tokenPrefix,
        scopes: token.scopes,
        created_at: token.createdAt.toISOString(),
        expires_at: token.expiresAt.toISOString(),
        last_used_at: token.lastUsedAt ? token.lastUsedAt.toISOString() : null,
        revoked_at: token.revokedAt ? token.revokedAt.toISOString() : null,
      })),
    });
  }),
);

router.post(
  "/v1/dashboard/personal-access-tokens",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const { actor } = tenant;

    if (actor.kind === "root") {
      throw new HttpError(403, "insufficient_role", "A personal access token must belong to a user.");
    }

    const payload = dashboardCreatePersonalAccessTokenSchema.parse(req.body ?? {});
    const label = payload.label?.trim() || "CLI setup token";
    const expiresInMinutes = payload.expires_in_minutes ?? PAT_DEFAULT_TTL_MINUTES;

    const personalAccessToken = generateApiKey();
    const tokenHash = await hashApiKey(personalAccessToken);
    const tokenPrefix = personalAccessToken.slice(0, PAT_PREFIX_LENGTH);
    const expiresAt = new Date(Date.now() + expiresInMinutes * 60 * 1000);
    const auditContext = extractAuditContext(req);

    const record = await prisma.portalPersonalAccessToken.create({
      data: {
        tenantId: tenant.id,
        userId: actor.userId,
        membershipId: await membershipIdFor(tenant.id, actor.userId),
        role: tenant.role,
        name: label,
        tokenHash,
        tokenPrefix,
        // PATs carry no scopes: a PAT acts with its user's role (requireTenantRole). The
        // column stays so tokens issued before scopes were dropped still list theirs.
        scopes: [],
        expiresAt,
      },
    });

    logAuditEventAsync(
      AUDIT_EVENTS.PORTAL_PAT_ISSUED,
      {
        tenantId: tenant.id,
        userId: actor.userId,
        success: true,
        metadata: {
          tokenId: record.id,
          label,
          expiresAt: record.expiresAt.toISOString(),
        },
      },
      auditContext,
    );

    res.status(201).json({
      personal_access_token: personalAccessToken,
      prefix: tokenPrefix,
      name: record.name,
      scopes: record.scopes,
      expires_at: record.expiresAt.toISOString(),
    });
  }),
);

router.post(
  "/v1/dashboard/personal-access-tokens/:tokenId/revoke",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const tokenId = req.params.tokenId;
    const tokenRecord = await prisma.portalPersonalAccessToken.findFirst({
      where: { id: tokenId, tenantId: tenant.id },
    });

    if (!tokenRecord) {
      throw new HttpError(404, "token_not_found", "Personal access token not found for this tenant.");
    }

    if (tokenRecord.revokedAt) {
      res.json({ revoked: false, revoked_at: tokenRecord.revokedAt.toISOString() });
      return;
    }

    const revokedAt = await revokePersonalAccessToken(tokenId);

    const auditContext = extractAuditContext(req);

    logAuditEventAsync(
      AUDIT_EVENTS.PORTAL_PAT_REVOKED,
      {
        tenantId: tenant.id,
        userId: tenant.actor.userId,
        success: true,
        metadata: {
          tokenId: tokenRecord.id,
          label: tokenRecord.name,
        },
      },
      auditContext,
    );

    res.json({ revoked: true, revoked_at: revokedAt.toISOString() });
  }),
);

export { router as dashboardPatRoutes };
