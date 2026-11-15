// /v1/dashboard/agents and an agent's tool-call list
import express from "express";
import { randomUUID } from "crypto";
import { ToolCallStatus } from "@prisma/client";
import { z } from "zod";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../../services/auditLog";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { retireAgentPolicies } from "../../policies/gridCells";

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
  requireTenantRole("ADMIN", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const payload = dashboardCreateAgentSchema.parse(req.body ?? {});
    const normalizedName = payload.name?.trim();
    const agentName = normalizedName && normalizedName.length > 0 ? normalizedName : null;
    const agentId = randomUUID();
    const auditContext = extractAuditContext(req);

    try {
      const createdAgent = await prisma.agent.create({
        data: {
          id: agentId,
          tenantId: tenant.id,
          name: agentName,
          slug: null,
        },
      });

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_CREATE_SUCCESS,
        {
          tenantId: tenant.id,
          userId: tenant.actor.userId,
          agentId: createdAgent.id,
          success: true,
        },
        auditContext,
      );

      res.status(201).json({
        agent: {
          id: createdAgent.id,
          name: createdAgent.name ?? createdAgent.id,
          status: "active",
          pendingCount: 0,
          color: getAgentColor(createdAgent.id),
          tenantId: createdAgent.tenantId,
          createdAt: createdAgent.createdAt.toISOString(),
          registeredAt: createdAgent.registeredAt ? createdAgent.registeredAt.toISOString() : null,
        },
      });
    } catch (error) {
      const errorCode = error instanceof HttpError ? error.code : "unexpected_error";

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_CREATE_FAILURE,
        {
          tenantId: tenant.id,
          userId: tenant.actor.userId,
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
  requireTenantRole("ADMIN", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const agentId = req.params.agentId;
    const auditContext = extractAuditContext(req);

    const agentRecord = await prisma.agent.findFirst({ where: { id: agentId, tenantId: tenant.id } });

    if (!agentRecord) {
      throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
    }

    try {
      // Its policies must not outlive it as every-agent policies (see retireAgentPolicies).
      await prisma.$transaction(async (tx) => {
        await retireAgentPolicies(tx, tenant.id, agentRecord.id);
        await tx.agent.delete({ where: { id: agentRecord.id, tenantId: tenant.id } });
      });

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_DELETE_SUCCESS,
        {
          tenantId: tenant.id,
          userId: tenant.actor.userId,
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
          tenantId: tenant.id,
          userId: tenant.actor.userId,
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

router.get(
  "/v1/dashboard/agents",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenantScope = tenantOf(req).id;
    const agents = await prisma.agent.findMany({
      where: { tenantId: tenantScope },
      include: {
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
      // Agents need no setup step since the signed-agent SDK was removed: one that exists can
      // be granted MCP access.
      status: "active",
      pendingCount: agent._count.toolCalls,
      color: getAgentColor(agent.id),
      tenantId: agent.tenantId,
      createdAt: agent.createdAt.toISOString(),
      registeredAt: agent.registeredAt ? agent.registeredAt.toISOString() : null,
    }));

    res.json({ agents: formattedAgents });
  }),
);

router.get(
  "/v1/dashboard/agents/:agentId/tool-calls",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const { agentId } = req.params;
    const tenantScope = tenantOf(req).id;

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
