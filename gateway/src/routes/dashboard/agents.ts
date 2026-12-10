// /v1/dashboard/agents: list, create and delete agents
import express from "express";
import { randomUUID } from "crypto";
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
          createdAt: createdAgent.createdAt.toISOString(),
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
      select: { id: true, name: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });

    const formattedAgents = agents.map((agent) => ({
      id: agent.id,
      name: agent.name || agent.id,
      createdAt: agent.createdAt.toISOString(),
    }));

    res.json({ agents: formattedAgents });
  }),
);

export { router as dashboardAgentRoutes };
