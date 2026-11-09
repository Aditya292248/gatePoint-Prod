// /v1/dashboard/personal-access-tokens
import express from "express";
import { MembershipRole } from "@prisma/client";
import { z } from "zod";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { generateApiKey, hashApiKey } from "../../utils/security";
import { revokePersonalAccessToken } from "../../utils/personalAccessToken";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../../services/auditLog";
import { asyncHandler } from "../../lib/asyncHandler";
import { type PortalRequest, authenticateRootAdmin } from "../../middleware/portalAuth";

const PAT_DEFAULT_TTL_MS = 60 * 60 * 1000;

const DEFAULT_PAT_SCOPES = ["agents:create", "agents:keys:attach", "agents:keys:verify"] as const;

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
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to list personal access tokens.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can manage personal access tokens.");
    }

    const tokens = await prisma.portalPersonalAccessToken.findMany({
      where: { tenantId: auth.tenantId, revokedAt: null },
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
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to create personal access tokens.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can create personal access tokens.");
    }

    const payload = dashboardCreatePersonalAccessTokenSchema.parse(req.body ?? {});
    const label = payload.label?.trim() || "CLI setup token";
    const expiresInMinutes = payload.expires_in_minutes ?? 60;

    const personalAccessToken = generateApiKey();
    const tokenHash = await hashApiKey(personalAccessToken);
    const tokenPrefix = personalAccessToken.slice(0, 8);
    const expiresAt = new Date(Date.now() + expiresInMinutes * 60 * 1000);
    const auditContext = extractAuditContext(req);

    const record = await prisma.portalPersonalAccessToken.create({
      data: {
        tenantId: auth.tenantId,
        userId: auth.userId,
        role: auth.role,
        name: label,
        tokenHash,
        tokenPrefix,
        scopes: [...DEFAULT_PAT_SCOPES],
        expiresAt,
      },
    });

    logAuditEventAsync(
      AUDIT_EVENTS.PORTAL_PAT_ISSUED,
      {
        tenantId: auth.tenantId,
        userId: auth.userId,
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
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to revoke personal access tokens.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can revoke personal access tokens.");
    }

    const tokenId = req.params.tokenId;
    const tokenRecord = await prisma.portalPersonalAccessToken.findUnique({ where: { id: tokenId } });

    if (!tokenRecord || tokenRecord.tenantId !== auth.tenantId) {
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
        tenantId: auth.tenantId,
        userId: auth.userId,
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
