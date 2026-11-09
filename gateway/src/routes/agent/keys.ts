// /v1/agent/keys: list keys and revoke a key
import express from "express";
import { z } from "zod";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../../services/auditLog";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateAgent, enforceSignedRequest } from "../../middleware/agentAuth";

const revokeKeySchema = z
  .object({
    reason: z
      .string()
      .min(1, "Revocation reason is required")
      .max(512, "Revocation reason must be at most 512 characters")
      .refine((val) => !val.includes("\0"), {
        message: "Revocation reason cannot contain null bytes",
      }),
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

// Key revocation endpoint
router.post(
  "/v1/agent/keys/:keyId/revoke",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const { keyId } = req.params;
    const payload = revokeKeySchema.parse(req.body);
    const auditContext = extractAuditContext(req);

    // Validate keyId format
    if (!keyId || typeof keyId !== "string" || keyId.length < 1 || keyId.length > 128) {
      // Log revocation failure
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_KEY_REVOKE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "invalid_key_id",
          metadata: {
            keyId,
            reasonLength: payload.reason.length,
          },
        },
        auditContext,
      );

      throw new HttpError(400, "invalid_key_id", "Key ID must be a valid string between 1 and 128 characters.");
    }

    // Find the key and verify ownership
    const agentKey = await prisma.agentKey.findUnique({
      where: { id: keyId },
      include: { agent: true },
    });

    if (!agentKey) {
      // Log revocation failure
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_KEY_REVOKE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "key_not_found",
          metadata: {
            keyId,
            reasonLength: payload.reason.length,
          },
        },
        auditContext,
      );

      throw new HttpError(404, "key_not_found", "Agent key not found.");
    }

    if (agentKey.agentId !== req.auth.agentId) {
      // Log revocation failure
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_KEY_REVOKE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "key_not_owned",
          metadata: {
            keyId,
            actualOwner: agentKey.agentId,
            reasonLength: payload.reason.length,
          },
        },
        auditContext,
      );

      throw new HttpError(403, "key_not_owned", "You can only revoke your own keys.");
    }

    if (agentKey.revokedAt) {
      // Log revocation failure
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_KEY_REVOKE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "key_already_revoked",
          metadata: {
            keyId,
            revokedAt: agentKey.revokedAt.toISOString(),
            reasonLength: payload.reason.length,
          },
        },
        auditContext,
      );

      throw new HttpError(
        409,
        "key_already_revoked",
        `Key was already revoked at ${agentKey.revokedAt.toISOString()}.`,
      );
    }

    try {
      // Revoke the key
      await prisma.agentKey.update({
        where: { id: keyId },
        data: {
          revokedAt: new Date(),
          revokedBy: req.auth.agentId,
          revokedReason: payload.reason,
        },
      });

      // Log successful revocation
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_KEY_REVOKE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: true,
          metadata: {
            keyId,
            reasonLength: payload.reason.length,
            keyCreatedAt: agentKey.createdAt.toISOString(),
          },
        },
        auditContext,
      );

      res.json({ success: true });
    } catch (error) {
      // Log revocation failure
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_KEY_REVOKE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "database_error",
          metadata: {
            keyId,
            reasonLength: payload.reason.length,
            errorMessage: error instanceof Error ? error.message : String(error),
          },
        },
        auditContext,
      );

      throw error;
    }
  }),
);

// List agent keys endpoint
router.get(
  "/v1/agent/keys",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const keys = await prisma.agentKey.findMany({
      where: { agentId: req.auth.agentId },
      select: {
        id: true,
        pubkeyB64url: true,
        createdAt: true,
        revokedAt: true,
        revokedBy: true,
        revokedReason: true,
      },
      orderBy: { createdAt: "desc" },
    });

    const formattedKeys = keys.map((key) => ({
      id: key.id,
      pubkeyB64url: key.pubkeyB64url,
      createdAt: key.createdAt.toISOString(),
      isActive: !key.revokedAt,
      revokedAt: key.revokedAt?.toISOString() || null,
      revokedBy: key.revokedBy || null,
      revokedReason: key.revokedReason || null,
    }));

    res.json({ keys: formattedKeys });
  }),
);

export { router as agentKeyRoutes };
