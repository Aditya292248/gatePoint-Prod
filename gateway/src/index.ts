// Gateway routes, registered on one router that app.ts mounts. M2-2 moves them into
// routes/*: the portal, tenant and agent routes are there already (mounted below in
// their original positions); the dashboard and audit-log routes are still inline.
import express from "express";
import { randomUUID } from "crypto";
import { Prisma, ToolCallStatus, ApprovalStatus, MembershipRole } from "@prisma/client";
import { z, ZodError } from "zod";
import { zodTextFormat } from "openai/helpers/zod";

import { HttpError } from "./lib/errors";
import { prisma } from "./prisma";
import { generateApiKey, hashApiKey, sanitizeTenantId } from "./utils/security";
import { Base64ValidationError } from "./utils/base64";
import { revokePersonalAccessToken } from "./utils/personalAccessToken";
import { policyDocumentSchema } from "./policies/types";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "./services/auditLog";
import { openai } from "./services/openai";
import { sendWebhook } from "./utils/webhook";
import { assertCanDecideApprovals, assertCanEditPolicies } from "./utils/authz";
import { assertToolCallDecidable, decidedByUserId, DECIDABLE_TOOL_CALL_STATUS } from "./utils/decision";
import { latestEnabledPolicyQuery } from "./utils/policyUpdate";
import { asyncHandler } from "./lib/asyncHandler";
import { decodeBase64Url, assertPublicKeyLength } from "./lib/ed25519";
import { agentIdValidator } from "./lib/schemas";
import { type PortalRequest, getTenantScope, ensurePortalScope, authenticateRootAdmin } from "./middleware/portalAuth";
import { portalRoutes } from "./routes/portal";
import { tenantRoutes } from "./routes/tenants";
import { agentRegisterRoutes } from "./routes/agent/register";
import { agentAuthRoutes } from "./routes/agent/auth";
import { agentPolicyRoutes } from "./routes/agent/policies";
import { agentCallRoutes } from "./routes/agent/calls";
import { agentKeyRoutes } from "./routes/agent/keys";

const PAT_DEFAULT_TTL_MS = 60 * 60 * 1000;

const DEFAULT_PAT_SCOPES = ["agents:create", "agents:keys:attach", "agents:keys:verify"] as const;

const agentSetupSchema = z
  .object({
    agent_id: agentIdValidator.optional(),
    agent_name: z
      .string()
      .min(1, "Agent name must be at least 1 character")
      .max(128, "Agent name must be at most 128 characters")
      .optional(),
    agent_pubkey_b64url: z
      .string()
      .min(1, "Agent public key is required")
      .regex(/^[A-Za-z0-9_-]+$/, "Agent public key must be valid base64url format (no padding)")
      .refine((val) => val.length >= 32 && val.length <= 256, {
        message: "Agent public key must be between 32 and 256 characters",
      }),
    issue_api_key: z.boolean().optional(),
  })
  .strict("Unknown fields are not allowed");

const updateIntentReadStatusSchema = z
  .object({
    read: z.boolean(),
  })
  .strict("Unknown fields are not allowed");

const bulkIntentReadStatusSchema = z
  .object({
    tool_id: z
      .string()
      .min(1, "tool_id must be at least 1 character")
      .max(128, "tool_id must be at most 128 characters")
      .regex(/^[a-zA-Z0-9_-]+$/, "tool_id must contain only alphanumeric characters, underscores, and hyphens")
      .optional(),
    read: z.boolean(),
  })
  .strict("Unknown fields are not allowed");

const dashboardCreateAgentSchema = z
  .object({
    name: z
      .string()
      .min(1, "Agent name must be at least 1 character")
      .max(128, "Agent name must be at most 128 characters")
      .optional(),
  })
  .strict("Unknown fields are not allowed");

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

const generatePolicySchema = z
  .object({
    description: z.string().min(10, "Description must be at least 10 characters").max(5000, "Description too long"),
    scope: z.object({
      tenant_id: z.string().min(1),
      agent_id: z.string().optional(),
      tool_id: z.string().optional(),
    }),
  })
  .strict("Unknown fields are not allowed");

const auditLogsQuerySchema = z
  .object({
    tenantId: z.string().min(1).max(128).optional(),
    agentId: z.string().min(1).max(128).optional(),
    eventType: z.string().min(1).max(128).optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(1000).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

router.use(portalRoutes);
router.use(tenantRoutes);

// Dashboard API endpoints
router.get(
  "/v1/dashboard/tenant",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to view tenant details.");
    }

    const tenantRecord = await prisma.tenant.findUnique({
      where: { id: auth.tenantId },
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
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to manage API keys.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can generate tenant API keys.");
    }

    const payload = dashboardIssueTenantApiKeySchema.parse(req.body ?? {});
    const existingKey = await prisma.tenantApiKey.findUnique({
      where: { tenantId: auth.tenantId },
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
        where: { tenantId: auth.tenantId },
        create: {
          tenantId: auth.tenantId,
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
          tenantId: auth.tenantId,
          userId: auth.userId,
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
          tenantId: auth.tenantId,
          userId: auth.userId,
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
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to revoke API keys.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can revoke tenant API keys.");
    }

    const existingKey = await prisma.tenantApiKey.findUnique({
      where: { tenantId: auth.tenantId },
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
      where: { tenantId: auth.tenantId },
      data: {
        isActive: false,
        revokedAt,
      },
    });

    const auditContext = extractAuditContext(req);

    logAuditEventAsync(
      AUDIT_EVENTS.TENANT_API_KEY_REVOKED,
      {
        tenantId: auth.tenantId,
        userId: auth.userId,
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

router.post(
  "/v1/dashboard/agents",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to create agents.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can create agents.");
    }

    const payload = dashboardCreateAgentSchema.parse(req.body ?? {});
    const normalizedName = payload.name?.trim();
    const agentName = normalizedName && normalizedName.length > 0 ? normalizedName : null;
    const agentId = randomUUID();
    const auditContext = extractAuditContext(req);

    try {
      const createdAgent = await prisma.agent.create({
        data: {
          id: agentId,
          tenantId: auth.tenantId,
          name: agentName,
          slug: null,
        },
      });

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_CREATE_SUCCESS,
        {
          tenantId: auth.tenantId,
          userId: auth.userId,
          agentId: createdAgent.id,
          success: true,
        },
        auditContext,
      );

      res.status(201).json({
        agent: {
          id: createdAgent.id,
          name: createdAgent.name ?? createdAgent.id,
          status: "pending_setup",
          pendingCount: 0,
          color: getAgentColor(createdAgent.id),
          tenantId: createdAgent.tenantId,
          createdAt: createdAgent.createdAt.toISOString(),
          registeredAt: createdAgent.registeredAt ? createdAgent.registeredAt.toISOString() : null,
          hasRegisteredKey: false,
        },
      });
    } catch (error) {
      const errorCode = error instanceof HttpError ? error.code : "unexpected_error";

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_CREATE_FAILURE,
        {
          tenantId: auth.tenantId,
          userId: auth.userId,
          agentId,
          success: false,
          errorCode,
        },
        auditContext,
      );

      throw error;
    }
  }),
);

router.delete(
  "/v1/dashboard/agents/:agentId",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to delete agents.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can delete agents.");
    }

    const agentId = req.params.agentId;
    const auditContext = extractAuditContext(req);

    const agentRecord = await prisma.agent.findUnique({ where: { id: agentId } });

    if (!agentRecord || agentRecord.tenantId !== auth.tenantId) {
      throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
    }

    try {
      await prisma.agent.delete({ where: { id: agentRecord.id } });

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_DELETE_SUCCESS,
        {
          tenantId: auth.tenantId,
          userId: auth.userId,
          agentId: agentRecord.id,
          success: true,
        },
        auditContext,
      );

      res.json({ deleted: true, deleted_at: new Date().toISOString() });
    } catch (error) {
      const errorCode = error instanceof HttpError ? error.code : "unexpected_error";

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_DELETE_FAILURE,
        {
          tenantId: auth.tenantId,
          userId: auth.userId,
          agentId: agentRecord.id,
          success: false,
          errorCode,
        },
        auditContext,
      );

      throw error;
    }
  }),
);

router.post(
  "/v1/dashboard/agent-setup",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(403, "insufficient_role", "A tenant context is required to set up an agent.");
    }

    if (auth.kind === "session" && auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can configure agents.");
    }

    ensurePortalScope(req, ["agents:create", "agents:keys:attach"]);

    const payload = agentSetupSchema.parse(req.body ?? {});
    const tenantId = auth.tenantId;
    const tenantRecord = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        apiKey: {
          select: {
            id: true,
            name: true,
            expiresAt: true,
            isActive: true,
            revokedAt: true,
          },
        },
      },
    });

    if (!tenantRecord) {
      throw new HttpError(404, "tenant_not_found", "Unable to locate tenant for agent setup.");
    }

    const normalizedAgentName = payload.agent_name?.trim();
    const agentName = normalizedAgentName && normalizedAgentName.length > 0 ? normalizedAgentName : null;

    let agentId = payload.agent_id ?? null;

    if (agentId) {
      const agentRecord = await prisma.agent.findUnique({ where: { id: agentId } });

      if (!agentRecord || agentRecord.tenantId !== tenantId) {
        throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
      }
    } else {
      do {
        agentId = randomUUID();
      } while (await prisma.agent.findUnique({ where: { id: agentId } }));
    }

    const resolvedAgentId = agentId;

    try {
      const decodedKey = decodeBase64Url(payload.agent_pubkey_b64url);
      assertPublicKeyLength(decodedKey);
    } catch (error) {
      if (error instanceof Base64ValidationError) {
        throw new HttpError(400, "invalid_public_key_format", error.message);
      }

      throw new HttpError(400, "invalid_public_key", "Agent public key is not valid base64url.");
    }

    let createdAgent = false;
    let createdKey = false;

    await prisma.$transaction(async (tx) => {
      const agentRecord = await tx.agent.findUnique({ where: { id: resolvedAgentId } });
      const now = new Date();

      if (!agentRecord) {
        createdAgent = true;
        await tx.agent.create({
          data: {
            id: resolvedAgentId,
            tenantId,
            name: agentName,
            slug: null,
            registeredAt: now,
          },
        });
      } else {
        const updates: Prisma.AgentUpdateInput = {};

        if (agentName && agentRecord.name !== agentName) {
          updates.name = agentName;
        }

        if (!agentRecord.registeredAt) {
          updates.registeredAt = now;
        }

        if (Object.keys(updates).length > 0) {
          await tx.agent.update({
            where: { id: resolvedAgentId },
            data: updates,
          });
        }
      }

      const existingKeyRecord = await tx.agentKey.findFirst({
        where: {
          agentId: resolvedAgentId,
          pubkeyB64url: payload.agent_pubkey_b64url,
        },
      });

      if (!existingKeyRecord) {
        createdKey = true;
        await tx.agentKey.create({
          data: {
            agentId: resolvedAgentId,
            pubkeyB64url: payload.agent_pubkey_b64url,
          },
        });

        await tx.agent.update({
          where: { id: resolvedAgentId },
          data: { registeredAt: now },
        });
      }
    });

    if (createdAgent) {
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_CREATE_SUCCESS,
        {
          tenantId,
          userId: auth.userId,
          agentId: resolvedAgentId,
          success: true,
        },
        extractAuditContext(req),
      );
    }

    logAuditEventAsync(
      AUDIT_EVENTS.AGENT_REGISTER_SUCCESS,
      {
        tenantId,
        agentId: resolvedAgentId,
        success: true,
        metadata: {
          createdAgent,
          createdKey,
          publicKeyLength: payload.agent_pubkey_b64url.length,
        },
      },
      extractAuditContext(req),
    );

    if (createdKey) {
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_KEY_ADD,
        {
          tenantId,
          agentId: resolvedAgentId,
          success: true,
          metadata: {
            publicKeyLength: payload.agent_pubkey_b64url.length,
          },
        },
        extractAuditContext(req),
      );
    }

    let issuedApiKey: string | null = null;
    let issuedApiKeyRecord: { name: string; createdAt: Date; expiresAt: Date | null } | null = null;

    // Only issue/rotate tenant API key if explicitly requested (default is false)
    if (payload.issue_api_key === true) {
      const apiKey = generateApiKey();
      const keyHash = await hashApiKey(apiKey);
      const existingKey = tenantRecord.apiKey;
      const expiresAt = existingKey?.expiresAt ?? null;
      const label = existingKey?.name ?? "Agent setup API key";
      const auditContext = extractAuditContext(req);
      const auditEvent = existingKey ? AUDIT_EVENTS.TENANT_API_KEY_ROTATED : AUDIT_EVENTS.TENANT_API_KEY_ISSUED;

      const apiKeyRecord = await prisma.tenantApiKey.upsert({
        where: { tenantId },
        create: {
          tenantId,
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

      // Structured logging for explicit key rotation during agent setup
      console.info(
        JSON.stringify({
          event: "tenant_api_key_action",
          action: existingKey ? "rotated" : "issued",
          tenantId: sanitizeTenantId(tenantId),
          userId: auth.userId,
          agentId: resolvedAgentId,
          explicit: true,
          source: "agent_setup",
          timestamp: new Date().toISOString(),
        }),
      );

      logAuditEventAsync(
        auditEvent,
        {
          tenantId,
          userId: auth.userId,
          success: true,
          metadata: {
            expiresAt: apiKeyRecord.expiresAt ? apiKeyRecord.expiresAt.toISOString() : null,
            label,
            rotated: Boolean(existingKey),
            explicit: true,
            source: "agent_setup",
          },
        },
        auditContext,
      );

      issuedApiKey = apiKey;
      issuedApiKeyRecord = {
        name: apiKeyRecord.name,
        createdAt: apiKeyRecord.createdAt,
        expiresAt: apiKeyRecord.expiresAt,
      };
    }

    const agentRecord = await prisma.agent.findUnique({
      where: { id: resolvedAgentId },
      select: {
        id: true,
        name: true,
      },
    });

    res.status(createdKey ? 201 : 200).json({
      tenant: {
        id: tenantRecord.id,
        name: tenantRecord.name,
      },
      agent: {
        id: agentRecord?.id ?? resolvedAgentId,
        name: agentRecord?.name ?? resolvedAgentId,
      },
      tenant_api_key:
        issuedApiKey && issuedApiKeyRecord
          ? {
              api_key: issuedApiKey,
              name: issuedApiKeyRecord.name,
              created_at: issuedApiKeyRecord.createdAt.toISOString(),
              expires_at: issuedApiKeyRecord.expiresAt ? issuedApiKeyRecord.expiresAt.toISOString() : null,
            }
          : null,
    });
  }),
);

router.get(
  "/v1/dashboard/agents",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const tenantScope = getTenantScope(req);
    const agents = await prisma.agent.findMany({
      where: { tenantId: tenantScope },
      include: {
        keys: {
          select: {
            id: true,
            createdAt: true,
          },
          orderBy: {
            createdAt: "desc",
          },
          take: 1,
        },
        _count: {
          select: {
            toolCalls: {
              where: {
                status: "PENDING",
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    const formattedAgents = agents.map((agent) => ({
      id: agent.id,
      name: agent.name || agent.id,
      status: agent.registeredAt ? "registered" : "pending_setup",
      pendingCount: agent._count.toolCalls,
      color: getAgentColor(agent.id),
      tenantId: agent.tenantId,
      createdAt: agent.createdAt.toISOString(),
      registeredAt: agent.registeredAt ? agent.registeredAt.toISOString() : null,
      hasRegisteredKey: agent.keys.length > 0,
    }));

    res.json({ agents: formattedAgents });
  }),
);

router.get(
  "/v1/dashboard/agents/:agentId/tool-calls",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { agentId } = req.params;
    const tenantScope = getTenantScope(req);

    const agent = await prisma.agent.findFirst({
      where: { id: agentId, tenantId: tenantScope },
      select: { id: true },
    });

    if (!agent) {
      throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
    }

    const [recentCalls, pendingCalls] = await Promise.all([
      prisma.toolCall.findMany({
        where: {
          agentId: agentId,
          tenantId: tenantScope,
        },
        orderBy: {
          createdAt: "desc",
        },
        take: 50, // Baseline recent history
      }),
      prisma.toolCall.findMany({
        where: {
          agentId: agentId,
          status: ToolCallStatus.PENDING,
          tenantId: tenantScope,
        },
        orderBy: {
          createdAt: "desc",
        },
        take: 200,
      }),
    ]);

    const toolCalls = Array.from(
      new Map([...recentCalls, ...pendingCalls].map((call) => [call.id, call])).values(),
    ).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    // Group by toolId and format for dashboard
    const toolGroups = toolCalls.reduce(
      (acc, call) => {
        if (!acc[call.toolId]) {
          acc[call.toolId] = {
            toolId: call.toolId,
            calls: [],
            pendingCount: 0,
            totalCount: 0,
            unreadCount: 0,
          };
        }

        const isRead = call.readAt !== null;

        acc[call.toolId].calls.push({
          id: call.id,
          intent: call.intent || `Call to ${call.toolId}`,
          timestamp: formatTimestamp(call.createdAt),
          status: call.status.toLowerCase(),
          args: call.args,
          meta: call.meta,
          response: call.response,
          errorMessage: call.errorMessage,
          read: isRead,
        });

        acc[call.toolId].totalCount++;
        if (call.status === "PENDING") {
          acc[call.toolId].pendingCount++;
        }

        if (!isRead) {
          acc[call.toolId].unreadCount++;
        }

        return acc;
      },
      {} as Record<string, any>,
    );

    res.json({ toolGroups });
  }),
);

router.get(
  "/v1/dashboard/summary",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const tenantScope = getTenantScope(req);
    const tenantDetailsPromise = prisma.tenant.findUnique({
      where: { id: tenantScope },
      select: {
        id: true,
        name: true,
      },
    });

    const [unreadCalls, pendingCalls, tenantDetails] = await Promise.all([
      prisma.toolCall.findMany({
        where: {
          readAt: null,
          tenantId: tenantScope,
        },
        orderBy: { createdAt: "desc" },
        include: {
          agent: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        take: 100,
      }),
      prisma.toolCall.findMany({
        where: {
          status: ToolCallStatus.PENDING,
          tenantId: tenantScope,
        },
        orderBy: { createdAt: "desc" },
        include: {
          agent: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        take: 100,
      }),
      tenantDetailsPromise,
    ]);

    type UnreadStats = {
      agentName: string;
      total: number;
      succeeded: number;
      failed: number;
      pending: number;
      tools: Set<string>;
    };

    type PendingStats = {
      agentName: string;
      total: number;
      tools: Set<string>;
    };

    const unreadStats = new Map<string, UnreadStats>();
    const pendingStats = new Map<string, PendingStats>();
    const policyLookupCandidates: PolicyLookupCandidate[] = [];

    const unreadSummaryBase: DashboardSummaryCall[] = [];
    for (const call of unreadCalls) {
      const agentName = call.agent?.name ?? call.agentId;
      const stats = unreadStats.get(call.agentId) ?? {
        agentName,
        total: 0,
        succeeded: 0,
        failed: 0,
        pending: 0,
        tools: new Set<string>(),
      };

      stats.total += 1;
      stats.tools.add(call.toolId);

      if (call.status === ToolCallStatus.SUCCEEDED) {
        stats.succeeded += 1;
      } else if (call.status === ToolCallStatus.FAILED) {
        stats.failed += 1;
      } else {
        stats.pending += 1;
      }

      unreadStats.set(call.agentId, stats);

      const policyIdentifier = extractPolicyIdentifier(call.errorMessage);
      if (policyIdentifier && (call.errorCode === "policy_denied" || call.errorCode === "pending_approval")) {
        policyLookupCandidates.push({ tenantId: call.tenantId, policyIdentifier });
      }

      unreadSummaryBase.push({
        id: call.id,
        tenant_id: call.tenantId,
        agent_id: call.agentId,
        agent_name: agentName,
        tool_id: call.toolId,
        intent: call.intent ? truncateText(call.intent, 500) : null,
        status: call.status,
        created_at: call.createdAt.toISOString(),
        args_preview: serializeJsonValue(call.args),
        result_preview: serializeJsonValue(call.response),
        error_code: call.errorCode ?? null,
        error_message: call.errorMessage ?? null,
        policy_identifier: policyIdentifier,
        policy_name: null,
        policy_version: null,
        policy_description: null,
      });
    }

    const pendingSummaryBase: DashboardSummaryCall[] = [];
    for (const call of pendingCalls) {
      const agentName = call.agent?.name ?? call.agentId;
      const stats = pendingStats.get(call.agentId) ?? {
        agentName,
        total: 0,
        tools: new Set<string>(),
      };

      stats.total += 1;
      stats.tools.add(call.toolId);
      pendingStats.set(call.agentId, stats);

      const policyIdentifier = extractPolicyIdentifier(call.errorMessage);
      if (policyIdentifier && (call.errorCode === "policy_denied" || call.errorCode === "pending_approval")) {
        policyLookupCandidates.push({ tenantId: call.tenantId, policyIdentifier });
      }

      pendingSummaryBase.push({
        id: call.id,
        tenant_id: call.tenantId,
        agent_id: call.agentId,
        agent_name: agentName,
        tool_id: call.toolId,
        intent: call.intent ? truncateText(call.intent, 500) : null,
        status: call.status,
        created_at: call.createdAt.toISOString(),
        args_preview: serializeJsonValue(call.args),
        result_preview: serializeJsonValue(call.response),
        error_code: call.errorCode ?? null,
        error_message: call.errorMessage ?? null,
        policy_identifier: policyIdentifier,
        policy_name: null,
        policy_version: null,
        policy_description: null,
      });
    }

    const policyDetails = await resolvePolicyDetailsForCalls(policyLookupCandidates);

    const unreadSummary = unreadSummaryBase.map((call) => {
      if (!call.policy_identifier) {
        return call;
      }

      const details = policyDetails.get(`${call.tenant_id}:${call.policy_identifier}`);
      if (!details) {
        return call;
      }

      return {
        ...call,
        policy_name: details.name,
        policy_version: details.version,
        policy_description: details.description,
      };
    });

    const pendingSummary = pendingSummaryBase.map((call) => {
      if (!call.policy_identifier) {
        return call;
      }

      const details = policyDetails.get(`${call.tenant_id}:${call.policy_identifier}`);
      if (!details) {
        return call;
      }

      return {
        ...call,
        policy_name: details.name,
        policy_version: details.version,
        policy_description: details.description,
      };
    });

    const agentSummaries = Array.from(unreadStats.values()).map((stats) => {
      const toolCount = stats.tools.size;
      const outcomeBits: string[] = [];
      if (stats.succeeded > 0) {
        outcomeBits.push(`${stats.succeeded} ${pluralize("success", stats.succeeded)}`);
      }
      if (stats.failed > 0) {
        outcomeBits.push(`${stats.failed} ${pluralize("failure", stats.failed)}`);
      }
      if (stats.pending > 0) {
        outcomeBits.push(`${stats.pending} pending`);
      }
      const outcomeSummary = outcomeBits.length > 0 ? ` (${outcomeBits.join(", ")})` : "";
      return `${stats.agentName} ran ${stats.total} ${pluralize("intent", stats.total)} across ${toolCount} ${pluralize("tool", toolCount)}${outcomeSummary}`;
    });

    const fallbackActivitySummary =
      unreadCalls.length === 0
        ? "No new agent activity since your last visit."
        : `While you were away, ${agentSummaries.join("; ")}.`;

    const pendingDetails = Array.from(pendingStats.values()).map((stats) => {
      const toolCount = stats.tools.size;
      return `${stats.agentName} (${stats.total} ${pluralize("intent", stats.total)} across ${toolCount} ${pluralize("tool", toolCount)})`;
    });

    const fallbackApprovalSummary =
      pendingCalls.length === 0
        ? "No actions require your approval right now."
        : `You have ${pendingCalls.length} pending ${pluralize("approval", pendingCalls.length)} across ${pendingStats.size} ${pluralize("agent", pendingStats.size)}. ${pendingDetails.join("; ")}.`;

    let activitySummary = fallbackActivitySummary;
    let approvalSummary = fallbackApprovalSummary;

    try {
      const llmSummary = await generateDashboardSummary({
        unreadCalls: unreadSummary,
        pendingCalls: pendingSummary,
        unreadAgents: Array.from(unreadStats.entries()).map(([agentId, stats]) => ({
          agent_id: agentId,
          agent_name: stats.agentName,
          total: stats.total,
          succeeded: stats.succeeded,
          failed: stats.failed,
          pending: stats.pending,
          tools: Array.from(stats.tools),
        })),
        pendingAgents: Array.from(pendingStats.entries()).map(([agentId, stats]) => ({
          agent_id: agentId,
          agent_name: stats.agentName,
          total: stats.total,
          tools: Array.from(stats.tools),
        })),
        totals: {
          unread: unreadCalls.length,
          pending: pendingCalls.length,
        },
      });

      activitySummary = llmSummary.activitySummary;
      approvalSummary = llmSummary.approvalSummary;
    } catch (error) {
      console.error("Failed to generate dashboard summary via OpenAI", error);
      // Fallback summaries are already set above, so we continue gracefully
    }

    res.json({
      activitySummary,
      approvalSummary,
      unreadCount: unreadCalls.length,
      pendingCount: pendingCalls.length,
      unreadAgents: unreadStats.size,
      pendingAgents: pendingStats.size,
      tenantId: tenantDetails?.id ?? tenantScope,
      tenantName: tenantDetails?.name ?? tenantScope,
    });
  }),
);

router.post(
  "/v1/dashboard/agents/:agentId/read-status",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { agentId } = req.params;
    const payload = bulkIntentReadStatusSchema.parse(req.body);
    const tenantScope = getTenantScope(req);

    const agent = await prisma.agent.findFirst({
      where: { id: agentId, tenantId: tenantScope },
      select: { id: true },
    });

    if (!agent) {
      throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
    }

    const result = await prisma.toolCall.updateMany({
      where: {
        agentId,
        ...(payload.tool_id ? { toolId: payload.tool_id } : {}),
        tenantId: tenantScope,
      },
      data: payload.read ? { readAt: new Date() } : { readAt: null },
    });

    res.json({ success: true, updatedCount: result.count });
  }),
);

router.post(
  "/v1/dashboard/tool-calls/:callId/read-status",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const payload = updateIntentReadStatusSchema.parse(req.body);
    const tenantScope = getTenantScope(req);

    const existing = await prisma.toolCall.findFirst({
      where: {
        id: callId,
        tenantId: tenantScope,
      },
    });

    if (!existing) {
      throw new HttpError(404, "tool_call_not_found", "Tool call not found for this tenant.");
    }

    const toolCall = await prisma.toolCall.update({
      where: { id: callId },
      data: payload.read ? { readAt: new Date() } : { readAt: null },
    });

    res.json({ success: true, toolCall });
  }),
);

router.post(
  "/v1/dashboard/tool-calls/:callId/approve",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const auth = (req as PortalRequest).portalAuth;
    assertCanDecideApprovals(auth);
    const tenantScope = getTenantScope(req);

    const toolCall = await prisma.$transaction(async (tx) => {
      const decidedAt = new Date();
      const { count } = await tx.toolCall.updateMany({
        where: {
          id: callId,
          status: DECIDABLE_TOOL_CALL_STATUS,
          tenantId: tenantScope,
        },
        data: {
          status: ToolCallStatus.SUCCEEDED,
          completedAt: decidedAt,
          readAt: decidedAt,
          errorCode: null,
          errorMessage: null,
        },
      });

      if (count === 0) {
        assertToolCallDecidable(await tx.toolCall.findUnique({ where: { id: callId } }), tenantScope);
        throw new HttpError(409, "already_decided", "Tool call has already been decided.");
      }

      await tx.approval.updateMany({
        where: {
          toolCallId: callId,
          status: ApprovalStatus.PENDING,
          tenantId: tenantScope,
        },
        data: {
          status: ApprovalStatus.APPROVED,
          decidedByUserId: decidedByUserId(auth),
          decidedAt,
        },
      });

      return tx.toolCall.findUniqueOrThrow({ where: { id: callId } });
    });

    // Send webhook notification asynchronously
    sendWebhook({
      event: "approval.approved",
      timestamp: new Date().toISOString(),
      data: {
        toolCallId: toolCall.id,
        tenantId: toolCall.tenantId,
        agentId: toolCall.agentId,
        toolId: toolCall.toolId,
        status: toolCall.status,
        args: toolCall.args,
        meta: toolCall.meta,
        result: toolCall.response,
      },
    }).catch((err) => {
      console.error("[Webhook] Failed to send approval webhook:", err);
    });

    res.json({ success: true, toolCall });
  }),
);

router.post(
  "/v1/dashboard/tool-calls/:callId/deny",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const auth = (req as PortalRequest).portalAuth;
    assertCanDecideApprovals(auth);
    const tenantScope = getTenantScope(req);

    const toolCall = await prisma.$transaction(async (tx) => {
      const decidedAt = new Date();
      const { count } = await tx.toolCall.updateMany({
        where: {
          id: callId,
          status: DECIDABLE_TOOL_CALL_STATUS,
          tenantId: tenantScope,
        },
        data: {
          status: ToolCallStatus.FAILED,
          completedAt: decidedAt,
          errorCode: "denied_by_admin",
          errorMessage: "Denied by admin",
          readAt: decidedAt,
        },
      });

      if (count === 0) {
        assertToolCallDecidable(await tx.toolCall.findUnique({ where: { id: callId } }), tenantScope);
        throw new HttpError(409, "already_decided", "Tool call has already been decided.");
      }

      await tx.approval.updateMany({
        where: {
          toolCallId: callId,
          status: ApprovalStatus.PENDING,
          tenantId: tenantScope,
        },
        data: {
          status: ApprovalStatus.DENIED,
          decidedByUserId: decidedByUserId(auth),
          decidedAt,
        },
      });

      return tx.toolCall.findUniqueOrThrow({ where: { id: callId } });
    });

    // Send webhook notification asynchronously
    sendWebhook({
      event: "approval.denied",
      timestamp: new Date().toISOString(),
      data: {
        toolCallId: toolCall.id,
        tenantId: toolCall.tenantId,
        agentId: toolCall.agentId,
        toolId: toolCall.toolId,
        status: toolCall.status,
        args: toolCall.args,
        meta: toolCall.meta,
        result: toolCall.response,
      },
    }).catch((err) => {
      console.error("[Webhook] Failed to send denial webhook:", err);
    });

    res.json({ success: true, toolCall });
  }),
);

// Dashboard policy listing endpoint
router.get(
  "/v1/dashboard/policies",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required to list policies");
    }

    const tenantId = auth.tenantId;
    const agentId = req.query.agent_id as string | undefined;

    const where: Prisma.PolicyWhereInput = {
      tenantId,
      isEnabled: true,
    };

    // Filter by agent_id if provided
    if (agentId) {
      where.agentId = agentId;
    }

    const policies = await prisma.policy.findMany({
      where,
      orderBy: [{ policyIdentifier: "asc" }, { version: "desc" }],
    });

    res.json({
      policies: policies.map((policy) => ({
        record_id: policy.id,
        policy_id: policy.policyIdentifier,
        version: policy.version,
        is_enabled: policy.isEnabled,
        name: policy.name,
        description: policy.description,
        schema_version: policy.schemaVersion,
        policy_hash: policy.policyHash,
        scope: {
          tenant_id: policy.tenantId,
          agent_id: policy.agentId ?? "*",
          tool_id: policy.toolId ?? "*",
        },
        created_at: policy.createdAt.toISOString(),
        updated_at: policy.updatedAt.toISOString(),
        policy: policy.policyJson,
      })),
    });
  }),
);

// Helper function to check if user has access to a tenant
async function userHasTenantAccess(userId: string, tenantId: string): Promise<boolean> {
  const membership = await prisma.tenantMembership.findUnique({
    where: {
      tenantId_userId: {
        tenantId,
        userId,
      },
    },
  });
  return Boolean(membership);
}

// Policy generation endpoint
router.post(
  "/v1/dashboard/policies/generate",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth) {
      throw new HttpError(401, "unauthorized", "Missing authentication");
    }

    const payload = generatePolicySchema.parse(req.body);
    const requestedTenantId = payload.scope.tenant_id;

    let tenantId: string;

    if (auth.kind === "session") {
      // Portal session - use authenticated tenant
      tenantId = auth.tenantId;

      // Ensure tenant_id matches authenticated tenant
      if (requestedTenantId !== tenantId) {
        throw new HttpError(403, "forbidden", "Cannot generate policies for a different tenant");
      }
    } else if (auth.kind === "pat") {
      // Personal Access Token - validate user has access to requested tenant
      if (!requestedTenantId) {
        throw new HttpError(400, "bad_request", "tenant_id required when using Personal Access Token");
      }

      const hasAccess = await userHasTenantAccess(auth.userId, requestedTenantId);
      if (!hasAccess) {
        throw new HttpError(403, "forbidden", "User not authorized for tenant");
      }

      tenantId = requestedTenantId;
    } else if (auth.kind === "root") {
      // Root admin token - scoped to the tenant named in X-Gatepoint-Tenant
      tenantId = getTenantScope(req);

      if (requestedTenantId !== tenantId) {
        throw new HttpError(403, "forbidden", "Cannot generate policies for a different tenant");
      }
    } else {
      throw new HttpError(401, "unauthorized", "Unsupported auth type");
    }

    const systemPrompt = `You are a policy generator for an AI agent gateway system. Generate a complete policy document in JSON format based on the user's description.

POLICY SCHEMA:
{
  "policy_id": "unique-kebab-case-identifier",
  "schema_version": "2024-05-01",
  "name": "Human-readable policy name",
  "description": "Detailed description of what this policy does",
  "scope": {
    "tenant_id": "provided-by-system",
    "agent_id": "*" or "specific-agent-id",
    "tool_id": "*" or "specific-tool-id"
  },
  "default_effect": "allow" | "deny" | "require_approval",
  "rules": [/* array of rule objects */]
}

RULE SCHEMA:
{
  "id": "unique-rule-identifier",
  "description": "What this rule does",
  "phase": "request" | "response" | "both",
  "match": [
    {
      "jsonpath": "$.path.to.field",
      "operator": "operator_name",
      "value": "comparison_value" // or "values": [...] for in/not_in/contains_any
    }
  ],
  "effect": "allow" | "deny" | "require_approval" | "redact",
  "reason": "Human-readable explanation shown to users",
  "redactions": [/* only for effect="redact" */
    {
      "jsonpath": "$.path.to.redact",
      "replacement": "[filtered]"
    }
  ]
}

AVAILABLE OPERATORS:
- equals, not_equals: Exact value match
- in, not_in: Value in/not in array (use "values": [...])
- contains, contains_any: String/array contains (contains_any uses "values": [...])
- prefix, suffix: String starts/ends with
- regex: Regular expression match (value is pattern string)
- exists, not_exists: Field existence check
- greater_than, greater_than_or_equal, less_than, less_than_or_equal: Numeric comparisons
- length_greater_than, length_less_than: String/array length
- hostname_in: URL hostname in list (use "value": ["host1.com", "host2.com"])

JSONPATH EXAMPLES:
- $.args.url - The URL being called
- $.args.method - HTTP method (GET, POST, etc)
- $.args.headers - Request headers object
- $.args.headers['user-agent'] - Specific header
- $.args.payload - Request body
- $.args.payload.amount - Nested field in payload
- $.meta.* - Custom metadata fields (e.g., $.meta.stage, $.meta.total_amount_usd)
- $.http_response.status - Response status code
- $.http_response.body - Response body
- $.http_response.body[*].field - Array element fields

JSONPATH RULES:
- Use simple paths only: dot names ($.a.b), wildcards ($.a.*, $.a[*]), array indexes ($.a[0]) and quoted keys ($['key'])
- Filter expressions ([?(...)]), script expressions ([(...)]) and deep scan ($..) are rejected

IMPORTANT GUIDELINES:
1. Rules are evaluated in order - FIRST MATCH WINS
2. If no rule matches, default_effect is applied
3. Use "phase": "request" for pre-execution checks
4. Use "phase": "response" for post-execution checks (e.g., redactions)
5. effect="redact" can ONLY be used with phase="response"
6. Match conditions within a rule are ANDed together (all must match)
7. Use descriptive rule IDs (kebab-case) like "allow-stripe-payments" or "deny-excessive-refunds"
8. Provide clear "reason" text - it's shown to users when rules trigger
9. For default deny policies, explicitly allow safe operations
10. For default allow policies, explicitly deny/require approval for risky operations

COMMON PATTERNS:
- Payment limits: Check $.meta.total_amount_usd with greater_than operator
- URL restrictions: Use hostname_in to whitelist/blacklist domains
- Quantity limits: Check $.args.payload.quantity with numeric operators
- Time-based rules: Check $.meta.days_since_delivery for refund windows
- Stage-based routing: Use $.meta.stage with equals to identify workflow steps
- User agent blocking: Use $.args.headers['user-agent'] with regex

Return ONLY valid JSON. Do not include markdown code blocks or explanations.`;

    try {
      const completion = await openai.chat.completions.create({
        model: "gpt-4-turbo-preview",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: payload.description },
        ],
        temperature: 0.3,
        max_tokens: 4096,
      });

      let generatedContent = completion.choices[0]?.message?.content;

      if (!generatedContent) {
        throw new HttpError(500, "generation_failed", "OpenAI returned empty response");
      }

      // Strip markdown code blocks if present
      generatedContent = generatedContent
        .replace(/^```json\n?/i, "")
        .replace(/\n?```$/i, "")
        .trim();

      // Parse the generated JSON
      let policyDocument: unknown;
      try {
        policyDocument = JSON.parse(generatedContent);
      } catch (parseError) {
        console.error("Failed to parse generated policy JSON:", parseError);
        throw new HttpError(500, "invalid_json", "Generated policy is not valid JSON");
      }

      // Validate against schema
      const validatedPolicy = policyDocumentSchema.parse(policyDocument);

      // Override scope to ensure it matches the request
      validatedPolicy.scope.tenant_id = tenantId;
      if (payload.scope.agent_id) {
        validatedPolicy.scope.agent_id = payload.scope.agent_id;
      }
      if (payload.scope.tool_id) {
        validatedPolicy.scope.tool_id = payload.scope.tool_id;
      }

      res.json({
        success: true,
        policy: validatedPolicy,
      });
    } catch (error) {
      if (error instanceof ZodError) {
        throw new HttpError(500, "validation_failed", `Generated policy failed validation: ${error.message}`);
      }
      if (error instanceof HttpError) {
        throw error;
      }
      console.error("Policy generation error:", error);
      throw new HttpError(500, "generation_error", "Failed to generate policy");
    }
  }),
);

/**
 * POST /v1/dashboard/policies
 * Create a new policy (when no policy exists for this agent)
 */
router.post(
  "/v1/dashboard/policies",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { policy, is_enabled = true } = req.body;

    // Validate policy structure using existing schema
    const validatedPolicy = policyDocumentSchema.parse(policy);

    // Verify tenant matches
    if (validatedPolicy.scope.tenant_id !== auth.tenantId) {
      throw new HttpError(403, "forbidden", "Cannot create policy for different tenant");
    }

    // Check if policy already exists for this agent
    const existingPolicy = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id,
        isEnabled: true,
      },
    });

    if (existingPolicy) {
      throw new HttpError(409, "conflict", "Policy already exists for this agent. Use update endpoint instead.");
    }

    // Verify tenant exists
    const tenant = await prisma.tenant.findUnique({
      where: { id: auth.tenantId },
    });

    if (!tenant) {
      throw new HttpError(404, "not_found", "Tenant not found");
    }

    // If agent_id specified, verify it exists
    if (validatedPolicy.scope.agent_id && validatedPolicy.scope.agent_id !== "*") {
      const agent = await prisma.agent.findFirst({
        where: {
          id: validatedPolicy.scope.agent_id,
          tenantId: auth.tenantId,
        },
      });

      if (!agent) {
        throw new HttpError(404, "not_found", `Agent ${validatedPolicy.scope.agent_id} not found`);
      }
    }

    // Get the latest version for this policy identifier to increment it
    const latestVersion = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        policyIdentifier: validatedPolicy.policy_id,
      },
      orderBy: { version: "desc" },
      select: { version: true },
    });

    // Create new policy
    const newPolicy = await prisma.policy.create({
      data: {
        policyIdentifier: validatedPolicy.policy_id,
        version: (latestVersion?.version ?? 0) + 1,
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id,
        toolId: validatedPolicy.scope.tool_id === "*" ? null : validatedPolicy.scope.tool_id,
        name: validatedPolicy.name,
        description: validatedPolicy.description,
        schemaVersion: validatedPolicy.schema_version,
        policyJson: validatedPolicy as any, // Store full policy
        isEnabled: is_enabled,
      },
    });

    // Log audit event
    await prisma.auditLog.create({
      data: {
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id,
        eventType: "POLICY_CREATED",
        success: true,
        metadata: {
          policy_id: validatedPolicy.policy_id,
          version: newPolicy.version,
          message: `Policy ${validatedPolicy.policy_id} created via dashboard`,
        },
      },
    });

    res.json({
      success: true,
      policy: {
        id: newPolicy.id,
        policy_id: newPolicy.policyIdentifier,
        version: newPolicy.version,
        is_enabled: newPolicy.isEnabled,
        created_at: newPolicy.createdAt,
      },
      message: "Policy created successfully",
    });
  }),
);

/**
 * GET /v1/dashboard/policies/:agentId
 * Get the active policy for a specific agent
 */
router.get(
  "/v1/dashboard/policies/:agentId",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agentId } = req.params;

    // Find the active policy for this agent
    const policy = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agentId === "*" ? null : agentId,
        isEnabled: true,
      },
      orderBy: {
        version: "desc", // Get latest version
      },
    });

    if (!policy) {
      res.json({
        success: true,
        policy: null,
        message: "No policy found for this agent",
      });
      return;
    }

    res.json({
      success: true,
      policy: {
        id: policy.id,
        policy_id: policy.policyIdentifier,
        version: policy.version,
        tenant_id: policy.tenantId,
        agent_id: policy.agentId || "*",
        name: policy.name,
        description: policy.description,
        policy_data: policy.policyJson, // Full PolicyDocument
        is_enabled: policy.isEnabled,
        created_at: policy.createdAt,
      },
    });
  }),
);

/**
 * PUT /v1/dashboard/policies/:policyId
 * Update an existing policy (overwrites with new version)
 */
router.put(
  "/v1/dashboard/policies/:policyId",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    assertCanEditPolicies(auth);

    const { policyId } = req.params;
    const { policy } = req.body;

    // Validate policy structure
    const validatedPolicy = policyDocumentSchema.parse(policy);

    // Verify tenant matches
    if (validatedPolicy.scope.tenant_id !== auth.tenantId) {
      throw new HttpError(403, "forbidden", "Cannot update policy for different tenant");
    }

    // Verify policy_id matches
    if (validatedPolicy.policy_id !== policyId) {
      throw new HttpError(400, "bad_request", "Policy ID mismatch");
    }

    const agentId = validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id;

    const { existingPolicy, updatedPolicy } = await prisma
      .$transaction(async (tx) => {
        const existing = await tx.policy.findFirst(latestEnabledPolicyQuery(auth.tenantId, policyId));

        if (!existing) {
          throw new HttpError(
            404,
            "not_found",
            "Policy not found for this tenant. Use create endpoint for new policies.",
          );
        }

        // Disable old version
        await tx.policy.update({
          where: { id: existing.id },
          data: { isEnabled: false },
        });

        // Create new version
        const created = await tx.policy.create({
          data: {
            policyIdentifier: validatedPolicy.policy_id,
            version: existing.version + 1, // Increment version
            tenantId: auth.tenantId,
            agentId,
            toolId: validatedPolicy.scope.tool_id === "*" ? null : validatedPolicy.scope.tool_id,
            name: validatedPolicy.name,
            description: validatedPolicy.description,
            schemaVersion: validatedPolicy.schema_version,
            policyJson: validatedPolicy as any,
            isEnabled: true,
          },
        });

        return { existingPolicy: existing, updatedPolicy: created };
      })
      .catch((error: unknown) => {
        // A concurrent update already wrote the next version (or the enabled row).
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new HttpError(409, "conflict", "Policy was updated concurrently. Reload and try again.");
        }
        throw error;
      });

    // Log audit event
    await prisma.auditLog.create({
      data: {
        tenantId: auth.tenantId,
        agentId,
        eventType: "POLICY_UPDATED",
        success: true,
        metadata: {
          policy_id: validatedPolicy.policy_id,
          old_version: existingPolicy.version,
          new_version: updatedPolicy.version,
          message: `Policy ${validatedPolicy.policy_id} updated via dashboard`,
        },
      },
    });

    res.json({
      success: true,
      policy: {
        id: updatedPolicy.id,
        policy_id: updatedPolicy.policyIdentifier,
        version: updatedPolicy.version,
        is_enabled: updatedPolicy.isEnabled,
        updated_at: updatedPolicy.createdAt,
      },
      message: "Policy updated successfully",
    });
  }),
);

/**
 * POST /v1/dashboard/tests/generate
 * Generate test scenarios for a policy using LLM
 */
router.post(
  "/v1/dashboard/tests/generate",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id, description, num_tests = 5 } = req.body;

    if (!agent_id || !description) {
      throw new HttpError(400, "bad_request", "agent_id and description are required");
    }

    // Validate num_tests range
    const testCount = Math.min(Math.max(parseInt(num_tests), 1), 10);

    // Load the agent's policy
    const policyRecord = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        isEnabled: true,
      },
      orderBy: { version: "desc" },
    });

    if (!policyRecord) {
      throw new HttpError(404, "not_found", "No policy found for this agent");
    }

    const policy = policyRecord.policyJson as any;

    // Create system prompt for test generation
    const systemPrompt = `You are a test scenario generator for AI agent policies. Generate exactly ${testCount} test scenarios to validate policy rules.

POLICY CONTEXT:
${JSON.stringify(policy, null, 2)}

Generate test scenarios as JSON array with this structure:
[
  {
    "name": "Test name describing what's being tested",
    "description": "Detailed description of the test scenario",
    "phase": "request" or "response",
    "mock_data": {
      "args": { /* request arguments like url, method, headers, payload */ },
      "meta": { /* metadata like amounts, counts, custom fields */ },
      "http_response": { /* only for response phase tests */ }
    },
    "expected_effect": "allow" | "deny" | "require_approval" | "redact",
    "expected_reason": "Why this effect should occur"
  }
]

IMPORTANT RULES:
1. Generate EXACTLY ${testCount} diverse test scenarios
2. Cover different policy rules - test each rule at least once if possible
3. Include both positive tests (rule matches) and negative tests (rule doesn't match)
4. Use realistic mock data that matches the policy's domain
5. Ensure mock_data contains fields that the policy rules check (JSONPath targets)
6. For numeric operators, use values that will trigger the condition
7. For URL checks, use realistic URLs that match the policy domain
8. For metadata fields, use appropriate field names from the policy rules
9. Make test names concise but descriptive (under 60 characters)
10. Vary the expected effects across tests (don't make all tests have the same effect)

Return ONLY the JSON array with exactly ${testCount} test scenarios, no markdown or explanations.`;

    const userPrompt = `Generate ${testCount} test scenarios for: ${description}

Create diverse test cases that validate the policy rules work correctly.`;

    try {
      const completion = await openai.chat.completions.create({
        model: "gpt-4-turbo-preview",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.4,
        max_tokens: 4096,
      });

      let generatedContent = completion.choices[0]?.message?.content;
      if (!generatedContent) {
        throw new HttpError(500, "generation_failed", "OpenAI returned empty response");
      }

      // Clean up response
      generatedContent = generatedContent
        .replace(/^```json\n?/i, "")
        .replace(/^```\n?/i, "")
        .replace(/\n?```$/i, "")
        .trim();

      // Parse tests
      let testScenarios;
      try {
        testScenarios = JSON.parse(generatedContent);
      } catch (parseError) {
        throw new HttpError(500, "invalid_json", "Generated tests are not valid JSON");
      }

      // Validate structure
      if (!Array.isArray(testScenarios)) {
        throw new HttpError(500, "invalid_structure", "Generated tests must be an array");
      }

      // Validate we got the right number
      if (testScenarios.length !== testCount) {
        console.warn(`Expected ${testCount} tests, got ${testScenarios.length}`);
      }

      res.json({
        success: true,
        tests: testScenarios,
        policy_id: policy.policy_id,
        agent_id: agent_id,
        requested_count: testCount,
        generated_count: testScenarios.length,
      });
    } catch (error) {
      console.error("Error generating tests:", error);

      if (error instanceof Error && error.message.includes("OpenAI")) {
        throw new HttpError(502, "llm_error", error.message);
      }

      throw error;
    }
  }),
);

/**
 * POST /v1/dashboard/tests
 * Save a test scenario to database
 */
router.post(
  "/v1/dashboard/tests",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id, test_scenario } = req.body;

    if (!agent_id || !test_scenario) {
      throw new HttpError(400, "bad_request", "agent_id and test_scenario are required");
    }

    // Save to database
    const savedTest = await prisma.testScenario.create({
      data: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        name: test_scenario.name,
        description: test_scenario.description,
        phase: test_scenario.phase,
        mockData: test_scenario.mock_data,
        expectedEffect: test_scenario.expected_effect,
        expectedReason: test_scenario.expected_reason,
      },
    });

    res.json({
      success: true,
      test_id: savedTest.id,
    });
  }),
);

/**
 * GET /v1/dashboard/tests
 * Get all test scenarios for an agent
 */
router.get(
  "/v1/dashboard/tests",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id } = req.query;

    if (!agent_id || typeof agent_id !== "string") {
      throw new HttpError(400, "bad_request", "agent_id is required");
    }

    const tests = await prisma.testScenario.findMany({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    res.json({
      success: true,
      tests: tests.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        phase: t.phase,
        mock_data: t.mockData,
        expected_effect: t.expectedEffect,
        expected_reason: t.expectedReason,
        created_at: t.createdAt,
      })),
      count: tests.length,
    });
  }),
);

/**
 * DELETE /v1/dashboard/tests/:test_id
 * Delete a test scenario
 */
router.delete(
  "/v1/dashboard/tests/:test_id",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { test_id } = req.params;

    await prisma.testScenario.delete({
      where: {
        id: test_id,
        tenantId: auth.tenantId, // Ensure user owns this test
      },
    });

    res.json({
      success: true,
    });
  }),
);

/**
 * POST /v1/dashboard/tests/evaluate
 * Evaluate test scenarios against agent's policy
 */
router.post(
  "/v1/dashboard/tests/evaluate",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id, test_ids } = req.body;

    if (!agent_id) {
      throw new HttpError(400, "bad_request", "agent_id is required");
    }

    // Load the agent's active policy
    const policyRecord = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        isEnabled: true,
      },
      orderBy: { version: "desc" },
    });

    if (!policyRecord) {
      throw new HttpError(404, "not_found", "No policy found for this agent");
    }

    const policy = policyRecord.policyJson as any;

    // Load tests to evaluate
    let testsToEvaluate;
    if (test_ids && test_ids.length > 0) {
      // Evaluate specific tests
      testsToEvaluate = await prisma.testScenario.findMany({
        where: {
          id: { in: test_ids },
          tenantId: auth.tenantId,
          agentId: agent_id,
        },
      });
    } else {
      // Evaluate all tests for this agent
      testsToEvaluate = await prisma.testScenario.findMany({
        where: {
          tenantId: auth.tenantId,
          agentId: agent_id,
        },
        orderBy: { createdAt: "desc" },
      });
    }

    if (testsToEvaluate.length === 0) {
      throw new HttpError(404, "not_found", "No tests found for this agent");
    }

    // Import policy evaluation engine
    const { evaluatePolicies } = await import("./policies/engine");

    // Evaluate each test
    const results = await Promise.all(
      testsToEvaluate.map(async (test) => {
        try {
          // Create evaluation context
          const context = {
            tenantId: auth.tenantId,
            agentId: agent_id,
            toolId: "test-tool",
            phase: test.phase as "request" | "response",
            payload: test.mockData as unknown as Record<string, unknown>,
          };

          // Load active policies for evaluation
          const activePolicies = await import("./policies/engine").then((m) =>
            m.loadActivePolicies(auth.tenantId, agent_id, "test-tool"),
          );

          // Evaluate policy
          const evaluation = evaluatePolicies(activePolicies, context);

          // Determine if test passed
          const passed = evaluation.decision.effect === test.expectedEffect;

          return {
            test_id: test.id,
            test_name: test.name,
            test_description: test.description,
            expected_effect: test.expectedEffect,
            expected_reason: test.expectedReason,
            actual_effect: evaluation.decision.effect,
            actual_reason: evaluation.decision.reason,
            matched_rule: evaluation.decision.rule,
            passed: passed,
            phase: test.phase,
            mock_data: test.mockData,
            evaluated_at: new Date().toISOString(),
          };
        } catch (error) {
          return {
            test_id: test.id,
            test_name: test.name,
            test_description: test.description,
            expected_effect: test.expectedEffect,
            expected_reason: test.expectedReason,
            actual_effect: "error",
            actual_reason: error instanceof Error ? error.message : "Evaluation failed",
            matched_rule: null,
            passed: false,
            phase: test.phase,
            mock_data: test.mockData,
            evaluated_at: new Date().toISOString(),
            error: true,
          };
        }
      }),
    );

    // Calculate summary statistics
    const totalTests = results.length;
    const passedTests = results.filter((r) => r.passed).length;
    const failedTests = results.filter((r) => !r.passed && !r.error).length;
    const errorTests = results.filter((r) => r.error).length;

    res.json({
      success: true,
      agent_id: agent_id,
      policy_id: policy.policy_id,
      policy_name: policy.name,
      summary: {
        total: totalTests,
        passed: passedTests,
        failed: failedTests,
        errors: errorTests,
        pass_rate: totalTests > 0 ? ((passedTests / totalTests) * 100).toFixed(1) : "0",
      },
      results: results,
      evaluated_at: new Date().toISOString(),
    });
  }),
);

/**
 * POST /v1/dashboard/tests/evaluate-single
 * Evaluate a single test scenario or custom data
 */
router.post(
  "/v1/dashboard/tests/evaluate-single",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id, test_data } = req.body;

    if (!agent_id || !test_data) {
      throw new HttpError(400, "bad_request", "agent_id and test_data are required");
    }

    // Load the agent's active policy
    const policyRecord = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        isEnabled: true,
      },
      orderBy: { version: "desc" },
    });

    if (!policyRecord) {
      throw new HttpError(404, "not_found", "No policy found for this agent");
    }

    const policy = policyRecord.policyJson as any;

    // Import policy evaluation engine
    const { evaluatePolicies, loadActivePolicies } = await import("./policies/engine");

    try {
      // Create evaluation context
      const context = {
        tenantId: auth.tenantId,
        agentId: agent_id,
        toolId: test_data.tool_id || "test-tool",
        phase: test_data.phase || "request",
        payload: test_data.payload,
      };

      // Load active policies for evaluation
      const activePolicies = await loadActivePolicies(auth.tenantId, agent_id, test_data.tool_id || "test-tool");

      // Evaluate policy
      const evaluation = evaluatePolicies(activePolicies, context);

      res.json({
        success: true,
        agent_id: agent_id,
        policy_id: policy.policy_id,
        evaluation: {
          effect: evaluation.decision.effect,
          reason: evaluation.decision.reason,
          matched_rule: evaluation.decision.rule,
          evaluated_rules: evaluation.decision.policy?.ruleSet || [],
        },
        evaluated_at: new Date().toISOString(),
      });
    } catch (error) {
      throw new HttpError(500, "evaluation_failed", error instanceof Error ? error.message : "Evaluation failed");
    }
  }),
);

// Helper functions
function getAgentColor(agentId: string): string {
  const colors = [
    "from-blue-600 to-blue-800",
    "from-purple-600 to-purple-800",
    "from-green-600 to-green-800",
    "from-orange-600 to-orange-800",
    "from-pink-600 to-pink-800",
    "from-indigo-600 to-indigo-800",
  ];

  // Use agentId hash to consistently assign colors
  let hash = 0;
  for (let i = 0; i < agentId.length; i++) {
    hash = ((hash << 5) - hash + agentId.charCodeAt(i)) & 0xffffffff;
  }

  return colors[Math.abs(hash) % colors.length];
}

function formatTimestamp(date: Date): string {
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function pluralize(word: string, count: number): string {
  return count === 1 ? word : `${word}s`;
}

type DashboardSummaryCall = {
  id: string;
  tenant_id: string;
  agent_id: string;
  agent_name: string;
  tool_id: string;
  intent: string | null;
  status: ToolCallStatus;
  created_at: string;
  args_preview: string | null;
  result_preview: string | null;
  error_code: string | null;
  error_message: string | null;
  policy_identifier: string | null;
  policy_name: string | null;
  policy_version: number | null;
  policy_description: string | null;
};

type DashboardSummaryAgentMetrics = {
  agent_id: string;
  agent_name: string;
  total: number;
  tools: string[];
};

type DashboardSummaryAgentActivityMetrics = DashboardSummaryAgentMetrics & {
  succeeded: number;
  failed: number;
  pending: number;
};

type DashboardSummaryPayload = {
  unreadCalls: DashboardSummaryCall[];
  pendingCalls: DashboardSummaryCall[];
  unreadAgents: DashboardSummaryAgentActivityMetrics[];
  pendingAgents: DashboardSummaryAgentMetrics[];
  totals: {
    unread: number;
    pending: number;
  };
};

type PolicyLookupCandidate = {
  tenantId: string;
  policyIdentifier: string;
};

type PolicyDetails = {
  identifier: string;
  name: string;
  version: number;
  description: string | null;
};

const dashboardSummarySchema = z.object({
  activity_summary: z.string(),
  approval_summary: z.string(),
});

const dashboardSummaryResponseFormat = zodTextFormat(dashboardSummarySchema, "dashboard_summary");

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function serializeJsonValue(value: Prisma.JsonValue | null | undefined, maxLength = 400): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const candidate = value as unknown;
  if (candidate === Prisma.DbNull || candidate === Prisma.JsonNull) {
    return null;
  }

  try {
    const text = JSON.stringify(value);
    if (text.length > maxLength) {
      return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
    }

    return text;
  } catch {
    return null;
  }
}

function extractPolicyIdentifier(reason: string | null | undefined): string | null {
  if (!reason) {
    return null;
  }

  const policyMatch = reason.match(/Policy\s+([A-Za-z0-9_.:-]+)/i);
  if (policyMatch && policyMatch[1]) {
    return policyMatch[1];
  }

  const defaultMatch = reason.match(/Default policy effect \([^)]*\) for ([A-Za-z0-9_.:-]+)/i);
  if (defaultMatch && defaultMatch[1]) {
    return defaultMatch[1];
  }

  return null;
}

async function resolvePolicyDetailsForCalls(candidates: PolicyLookupCandidate[]): Promise<Map<string, PolicyDetails>> {
  const grouped = new Map<string, Set<string>>();

  for (const candidate of candidates) {
    const identifier = candidate.policyIdentifier.trim();
    if (!identifier) {
      continue;
    }

    const existing = grouped.get(candidate.tenantId) ?? new Set<string>();
    existing.add(identifier);
    grouped.set(candidate.tenantId, existing);
  }

  if (grouped.size === 0) {
    return new Map();
  }

  const results = new Map<string, PolicyDetails>();

  for (const [tenantId, identifiers] of grouped.entries()) {
    if (identifiers.size === 0) {
      continue;
    }

    const policies = await prisma.policy.findMany({
      where: {
        tenantId,
        policyIdentifier: { in: Array.from(identifiers) },
      },
      orderBy: [{ version: "desc" }],
    });

    for (const policy of policies) {
      const key = `${tenantId}:${policy.policyIdentifier}`;
      if (results.has(key)) {
        continue;
      }

      results.set(key, {
        identifier: policy.policyIdentifier,
        name: policy.name || policy.policyIdentifier,
        version: policy.version,
        description: policy.description ?? null,
      });
    }
  }

  return results;
}

async function generateDashboardSummary(
  payload: DashboardSummaryPayload,
): Promise<{ activitySummary: string; approvalSummary: string }> {
  const systemPrompt = [
    "You create admin-facing summaries of agent tool call activity.",
    "Write two clear paragraphs: one about unread activity and one about approvals.",
    "Highlight notable agents, tools, counts, statuses, and any policies blocking progress.",
    "Use only the provided data, keep each paragraph under 120 words, respond in JSON, and avoid markdown.",
  ].join("\n");

  try {
    const response = await openai.responses.parse({
      model: "gpt-4o-mini",
      max_output_tokens: 300,
      input: [
        {
          role: "system",
          content: systemPrompt,
        },
        {
          role: "user",
          content: JSON.stringify(payload, null, 2),
        },
      ],
      text: {
        format: dashboardSummaryResponseFormat,
      },
    });

    const parsed = response.output_parsed;
    if (!parsed) {
      throw new Error("OpenAI response did not include required summary fields");
    }

    return {
      activitySummary: parsed.activity_summary.trim(),
      approvalSummary: parsed.approval_summary.trim(),
    };
  } catch (error) {
    // Handle OpenAI quota limits gracefully
    if (error instanceof Error && (error.message.includes("quota") || error.message.includes("429"))) {
      console.warn("OpenAI quota exceeded, using fallback summary");
      return {
        activitySummary: `Dashboard shows ${payload.unreadCalls.length} unread tool calls and ${payload.pendingCalls.length} pending approvals. Review the activity feed for details.`,
        approvalSummary: `There are ${payload.pendingCalls.length} pending approvals requiring attention. Check the approvals section for more information.`,
      };
    }

    // Re-throw other errors
    throw error;
  }
}

router.use(agentRegisterRoutes);
router.use(agentAuthRoutes);
router.use(agentPolicyRoutes);
router.use(agentCallRoutes);
router.use(agentKeyRoutes);

// Audit logs query endpoint
router.get(
  "/v1/audit-logs",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const query = auditLogsQuerySchema.parse(req.query);
    const auditContext = extractAuditContext(req);
    const tenantScope = getTenantScope(req);

    if (query.tenantId && query.tenantId !== tenantScope) {
      throw new HttpError(403, "forbidden", "Cannot read audit logs for a different tenant");
    }

    // Build where clause for filtering
    const where: any = { tenantId: tenantScope };

    if (query.agentId) {
      where.agentId = query.agentId;
    }

    if (query.eventType) {
      where.eventType = query.eventType;
    }

    if (query.startDate || query.endDate) {
      where.timestamp = {};
      if (query.startDate) {
        where.timestamp.gte = new Date(query.startDate);
      }
      if (query.endDate) {
        where.timestamp.lte = new Date(query.endDate);
      }
    }

    // Get total count for pagination
    const total = await prisma.auditLog.count({ where });

    // Get paginated results
    const logs = await prisma.auditLog.findMany({
      where,
      orderBy: { timestamp: "desc" },
      take: query.limit,
      skip: query.offset,
      select: {
        id: true,
        timestamp: true,
        eventType: true,
        tenantId: true,
        agentId: true,
        userId: true,
        ipAddress: true,
        userAgent: true,
        success: true,
        errorCode: true,
        metadata: true,
      },
    });

    // Log audit query access
    logAuditEventAsync(
      AUDIT_EVENTS.TENANT_AUTH_SUCCESS,
      {
        tenantId: tenantScope,
        userId: "admin",
        success: true,
        metadata: {
          queryFilters: {
            tenantId: query.tenantId,
            agentId: query.agentId,
            eventType: query.eventType,
            startDate: query.startDate,
            endDate: query.endDate,
          },
          resultCount: logs.length,
          totalCount: total,
          limit: query.limit,
          offset: query.offset,
        },
      },
      auditContext,
    );

    res.json({
      logs: logs.map((log) => ({
        id: log.id,
        timestamp: log.timestamp.toISOString(),
        eventType: log.eventType,
        tenantId: log.tenantId,
        agentId: log.agentId,
        userId: log.userId,
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        success: log.success,
        errorCode: log.errorCode,
        metadata: log.metadata,
      })),
      total,
      page: {
        limit: query.limit,
        offset: query.offset,
        hasMore: query.offset + query.limit < total,
      },
    });
  }),
);

export { router as gatewayRoutes };
