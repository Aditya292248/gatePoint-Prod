// /v1/dashboard/tenant and the tenant API key
import express from "express";
import { z } from "zod";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { generateApiKey, hashApiKey } from "../../utils/security";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../../services/auditLog";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";

const dashboardIssueTenantApiKeySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "API key name must be at least 1 character")
      .max(128, "API key name must be at most 128 characters")
      .optional(),
    expires_in_days: z
      .number({ invalid_type_error: "expires_in_days must be a number" })
      .int("expires_in_days must be an integer")
      .min(1, "expires_in_days must be at least 1 day")
      .max(365, "expires_in_days must be at most 365 days")
      .optional(),
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

// Dashboard API endpoints
router.get(
  "/v1/dashboard/tenant",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const tenantRecord = await prisma.tenant.findUnique({
      where: { id: tenant.id },
      select: {
        id: true,
        name: true,
        apiKey: {
          select: {
            name: true,
            createdAt: true,
            expiresAt: true,
            lastUsedAt: true,
            isActive: true,
            revokedAt: true,
          },
        },
      },
    });

    if (!tenantRecord) {
      throw new HttpError(404, "tenant_not_found", "Tenant could not be found.");
    }

    const hasActiveKey = Boolean(tenantRecord.apiKey && tenantRecord.apiKey.isActive && !tenantRecord.apiKey.revokedAt);

    res.json({
      tenant: {
        id: tenantRecord.id,
        name: tenantRecord.name,
        has_api_key: hasActiveKey,
        api_key_active: Boolean(tenantRecord.apiKey?.isActive && !tenantRecord.apiKey.revokedAt),
        api_key_name: tenantRecord.apiKey?.name ?? null,
        api_key_created_at: tenantRecord.apiKey?.createdAt ? tenantRecord.apiKey.createdAt.toISOString() : null,
        api_key_expires_at: tenantRecord.apiKey?.expiresAt ? tenantRecord.apiKey.expiresAt.toISOString() : null,
        api_key_last_used_at: tenantRecord.apiKey?.lastUsedAt ? tenantRecord.apiKey.lastUsedAt.toISOString() : null,
        api_key_revoked_at: tenantRecord.apiKey?.revokedAt ? tenantRecord.apiKey.revokedAt.toISOString() : null,
      },
    });
  }),
);

router.post(
  "/v1/dashboard/tenant/api-key",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const payload = dashboardIssueTenantApiKeySchema.parse(req.body ?? {});
    const existingKey = await prisma.tenantApiKey.findUnique({
      where: { tenantId: tenant.id },
    });

    const expiresAt = payload.expires_in_days
      ? new Date(Date.now() + payload.expires_in_days * 24 * 60 * 60 * 1000)
      : null;
    const label = payload.name ?? existingKey?.name ?? "Dashboard API key";
    const auditContext = extractAuditContext(req);
    const auditEvent = existingKey ? AUDIT_EVENTS.TENANT_API_KEY_ROTATED : AUDIT_EVENTS.TENANT_API_KEY_ISSUED;

    const apiKey = generateApiKey();

    try {
      const keyHash = await hashApiKey(apiKey);
      const record = await prisma.tenantApiKey.upsert({
        where: { tenantId: tenant.id },
        create: {
          tenantId: tenant.id,
          keyHash,
          name: label,
          expiresAt,
          isActive: true,
          revokedAt: null,
        },
        update: {
          keyHash,
          name: label,
          expiresAt,
          isActive: true,
          revokedAt: null,
          lastUsedAt: null,
          createdAt: new Date(),
        },
      });

      logAuditEventAsync(
        auditEvent,
        {
          tenantId: tenant.id,
          userId: tenant.actor.userId,
          success: true,
          metadata: {
            rotated: Boolean(existingKey),
            expiresAt: record.expiresAt ? record.expiresAt.toISOString() : null,
            label,
          },
        },
        auditContext,
      );

      res.status(existingKey ? 200 : 201).json({
        api_key: apiKey,
        name: record.name,
        created_at: record.createdAt.toISOString(),
        expires_at: record.expiresAt ? record.expiresAt.toISOString() : null,
      });
    } catch (error) {
      logAuditEventAsync(
        auditEvent,
        {
          tenantId: tenant.id,
          userId: tenant.actor.userId,
          success: false,
          errorCode: error instanceof HttpError ? error.code : "unexpected_error",
          metadata: {
            rotated: Boolean(existingKey),
            label,
          },
        },
        auditContext,
      );

      throw error;
    }
  }),
);

router.delete(
  "/v1/dashboard/tenant/api-key",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const existingKey = await prisma.tenantApiKey.findUnique({
      where: { tenantId: tenant.id },
    });

    if (!existingKey) {
      res.json({ revoked: false });
      return;
    }

    if (!existingKey.isActive && existingKey.revokedAt) {
      res.json({ revoked: false, revoked_at: existingKey.revokedAt.toISOString() });
      return;
    }

    const revokedAt = new Date();

    await prisma.tenantApiKey.update({
      where: { tenantId: tenant.id },
      data: {
        isActive: false,
        revokedAt,
      },
    });

    const auditContext = extractAuditContext(req);

    logAuditEventAsync(
      AUDIT_EVENTS.TENANT_API_KEY_REVOKED,
      {
        tenantId: tenant.id,
        userId: tenant.actor.userId,
        success: true,
        metadata: {
          label: existingKey.name,
          previousExpiresAt: existingKey.expiresAt ? existingKey.expiresAt.toISOString() : null,
        },
      },
      auditContext,
    );

    res.json({ revoked: true, revoked_at: revokedAt.toISOString() });
  }),
);

export { router as dashboardTenantRoutes };
