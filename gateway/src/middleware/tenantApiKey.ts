// Tenant API key authentication (X-Tenant-Api-Key), used by agent registration.
import { NextFunction, Request, Response as ExpressResponse } from "express";

import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { verifyApiKey, validateApiKeyFormat, isApiKeyExpired } from "../utils/security";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../services/auditLog";

function authenticateTenantApiKey(req: Request, _res: ExpressResponse, next: NextFunction): void {
  const apiKey = req.header("x-tenant-api-key");

  if (!apiKey) {
    next(new HttpError(401, "unauthorized", "Missing X-Tenant-Api-Key header."));
    return;
  }

  // Validate API key format
  if (!validateApiKeyFormat(apiKey)) {
    next(new HttpError(401, "unauthorized", "Invalid API key format."));
    return;
  }

  // Get tenant reference from request body
  const body = req.body as { tenant_id?: string; tenant_name?: string };
  const tenantIdInput = body?.tenant_id?.trim();
  const tenantNameInput = body?.tenant_name?.trim();

  void (async () => {
    let tenantRecord: { id: string; name: string } | null = null;

    if (tenantIdInput) {
      tenantRecord = await prisma.tenant.findUnique({
        where: { id: tenantIdInput },
        select: { id: true, name: true },
      });

      if (!tenantRecord) {
        throw new HttpError(404, "tenant_not_found", "Tenant not found for provided tenant_id.");
      }

      if (tenantNameInput && tenantRecord.name !== tenantNameInput) {
        throw new HttpError(400, "bad_request", "tenant_id and tenant_name do not reference the same tenant.");
      }
    } else if (tenantNameInput) {
      tenantRecord = await prisma.tenant.findUnique({
        where: { name: tenantNameInput },
        select: { id: true, name: true },
      });

      if (!tenantRecord) {
        throw new HttpError(404, "tenant_not_found", "Tenant not found for provided tenant name.");
      }
    } else {
      throw new HttpError(400, "bad_request", "tenant_id or tenant_name is required in request body.");
    }

    // Ensure downstream handlers can rely on tenant_id
    body.tenant_id = tenantRecord.id;
    body.tenant_name = tenantRecord.name;

    // Verify API key against database
    await verifyTenantApiKey(apiKey, tenantRecord.id, req, next);
  })().catch(next);
}

async function verifyTenantApiKey(apiKey: string, tenantId: string, req: Request, next: NextFunction): Promise<void> {
  const auditContext = extractAuditContext(req);

  try {
    // Find tenant API key (one-to-one relationship)
    const tenantApiKey = await prisma.tenantApiKey.findUnique({
      where: {
        tenantId,
      },
      include: {
        tenant: true,
      },
    });

    if (!tenantApiKey) {
      // Log tenant auth failure
      logAuditEventAsync(
        AUDIT_EVENTS.TENANT_AUTH_FAILURE,
        {
          tenantId,
          success: false,
          errorCode: "no_api_key_found",
          metadata: {
            apiKeyLength: apiKey.length,
          },
        },
        auditContext,
      );

      next(new HttpError(401, "unauthorized", "No API key found for tenant."));
      return;
    }

    if (!tenantApiKey.isActive || tenantApiKey.revokedAt) {
      // Log tenant auth failure
      logAuditEventAsync(
        AUDIT_EVENTS.TENANT_AUTH_FAILURE,
        {
          tenantId,
          success: false,
          errorCode: tenantApiKey.revokedAt ? "api_key_revoked" : "api_key_disabled",
          metadata: {
            apiKeyLength: apiKey.length,
          },
        },
        auditContext,
      );

      const message = tenantApiKey.revokedAt
        ? `API key was revoked at ${tenantApiKey.revokedAt.toISOString()}.`
        : "API key is disabled.";

      next(new HttpError(401, "unauthorized", message));
      return;
    }

    // Check if API key has expired
    if (isApiKeyExpired(tenantApiKey.expiresAt)) {
      // Log tenant auth failure
      logAuditEventAsync(
        AUDIT_EVENTS.TENANT_AUTH_FAILURE,
        {
          tenantId,
          success: false,
          errorCode: "api_key_expired",
          metadata: {
            apiKeyLength: apiKey.length,
            expiresAt: tenantApiKey.expiresAt?.toISOString(),
          },
        },
        auditContext,
      );

      next(new HttpError(401, "unauthorized", "API key has expired."));
      return;
    }

    // Verify API key hash
    const isValidKey = await verifyApiKey(apiKey, tenantApiKey.keyHash);

    if (!isValidKey) {
      // Log tenant auth failure
      logAuditEventAsync(
        AUDIT_EVENTS.TENANT_AUTH_FAILURE,
        {
          tenantId,
          success: false,
          errorCode: "invalid_api_key",
          metadata: {
            apiKeyLength: apiKey.length,
          },
        },
        auditContext,
      );

      next(new HttpError(401, "unauthorized", "Invalid API key."));
      return;
    }

    // Update last used timestamp
    await prisma.tenantApiKey.update({
      where: { id: tenantApiKey.id },
      data: { lastUsedAt: new Date() },
    });

    // Log successful tenant auth
    logAuditEventAsync(
      AUDIT_EVENTS.TENANT_AUTH_SUCCESS,
      {
        tenantId,
        success: true,
        metadata: {
          apiKeyLength: apiKey.length,
          lastUsedAt: new Date().toISOString(),
        },
      },
      auditContext,
    );

    // Add tenant info to request for later use
    req.apiKeyTenant = {
      id: tenantId,
      name: tenantApiKey.tenant.name,
    };

    next();
  } catch (error) {
    // Log tenant auth failure
    logAuditEventAsync(
      AUDIT_EVENTS.TENANT_AUTH_FAILURE,
      {
        tenantId,
        success: false,
        errorCode: "internal_error",
        metadata: {
          apiKeyLength: apiKey.length,
          errorMessage: error instanceof Error ? error.message : String(error),
        },
      },
      auditContext,
    );

    console.error("Error verifying tenant API key:", error);
    next(new HttpError(500, "internal_server_error", "Failed to verify API key."));
  }
}

export { authenticateTenantApiKey };
