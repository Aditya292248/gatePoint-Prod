// /v1/dashboard/agents, /v1/dashboard/agent-setup and an agent's tool-call list
import express from "express";
import { randomUUID } from "crypto";
import { Prisma, ToolCallStatus, MembershipRole } from "@prisma/client";
import { z } from "zod";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { generateApiKey, hashApiKey, sanitizeTenantId } from "../../utils/security";
import { Base64ValidationError } from "../../utils/base64";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../../services/auditLog";
import { asyncHandler } from "../../lib/asyncHandler";
import { decodeBase64Url, assertPublicKeyLength } from "../../lib/ed25519";
import { agentIdValidator } from "../../lib/schemas";
import {
  type PortalRequest,
  getTenantScope,
  ensurePortalScope,
  authenticateRootAdmin,
} from "../../middleware/portalAuth";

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

const dashboardCreateAgentSchema = z
  .object({
    name: z
      .string()
      .min(1, "Agent name must be at least 1 character")
      .max(128, "Agent name must be at most 128 characters")
      .optional(),
  })
  .strict("Unknown fields are not allowed");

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

const router = express.Router();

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

export { router as dashboardAgentRoutes };
