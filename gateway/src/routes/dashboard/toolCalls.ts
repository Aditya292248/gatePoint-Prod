// Tool-call read status, approve and deny
import express from "express";
import { ToolCallStatus, ApprovalStatus } from "@prisma/client";
import { z } from "zod";

import { appendDecision, CHAIN_TX_OPTIONS } from "../../audit/chain";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { sendWebhook } from "../../utils/webhook";
import { assertToolCallDecidable, decidedByUserId, DECIDABLE_TOOL_CALL_STATUS } from "../../utils/decision";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";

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

const router = express.Router();

router.post(
  "/v1/dashboard/agents/:agentId/read-status",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const { agentId } = req.params;
    const payload = bulkIntentReadStatusSchema.parse(req.body);
    const tenantScope = tenantOf(req).id;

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
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const payload = updateIntentReadStatusSchema.parse(req.body);
    const tenantScope = tenantOf(req).id;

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
      where: { id: callId, tenantId: tenantScope },
      data: payload.read ? { readAt: new Date() } : { readAt: null },
    });

    res.json({ success: true, toolCall });
  }),
);

router.post(
  "/v1/dashboard/tool-calls/:callId/approve",
  authenticateRootAdmin,
  requireTenantRole("REVIEWER"),
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const tenant = tenantOf(req);
    const tenantScope = tenant.id;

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
        assertToolCallDecidable(
          await tx.toolCall.findFirst({ where: { id: callId, tenantId: tenantScope } }),
          tenantScope,
        );
        throw new HttpError(409, "already_decided", "Tool call has already been decided.");
      }

      const pending = await tx.approval.findMany({
        where: { toolCallId: callId, status: ApprovalStatus.PENDING, tenantId: tenantScope },
        select: { id: true },
      });
      await tx.approval.updateMany({
        where: {
          toolCallId: callId,
          status: ApprovalStatus.PENDING,
          tenantId: tenantScope,
        },
        data: {
          status: ApprovalStatus.APPROVED,
          decidedByUserId: decidedByUserId(tenant.actor),
          decidedAt,
        },
      });
      await appendDecision(tx, {
        tenantId: tenantScope,
        kind: "approval.decided",
        payload: {
          toolCallId: callId,
          approvalIds: pending.map((approval) => approval.id),
          decision: "approved",
          decidedVia: "dashboard",
          actorKind: tenant.actor.kind,
          decidedByUserId: decidedByUserId(tenant.actor),
        },
      });

      return tx.toolCall.findFirstOrThrow({ where: { id: callId, tenantId: tenantScope } });
    }, CHAIN_TX_OPTIONS);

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
  requireTenantRole("REVIEWER"),
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const tenant = tenantOf(req);
    const tenantScope = tenant.id;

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
        assertToolCallDecidable(
          await tx.toolCall.findFirst({ where: { id: callId, tenantId: tenantScope } }),
          tenantScope,
        );
        throw new HttpError(409, "already_decided", "Tool call has already been decided.");
      }

      const pending = await tx.approval.findMany({
        where: { toolCallId: callId, status: ApprovalStatus.PENDING, tenantId: tenantScope },
        select: { id: true },
      });
      await tx.approval.updateMany({
        where: {
          toolCallId: callId,
          status: ApprovalStatus.PENDING,
          tenantId: tenantScope,
        },
        data: {
          status: ApprovalStatus.DENIED,
          decidedByUserId: decidedByUserId(tenant.actor),
          decidedAt,
        },
      });
      await appendDecision(tx, {
        tenantId: tenantScope,
        kind: "approval.decided",
        payload: {
          toolCallId: callId,
          approvalIds: pending.map((approval) => approval.id),
          decision: "denied",
          decidedVia: "dashboard",
          actorKind: tenant.actor.kind,
          decidedByUserId: decidedByUserId(tenant.actor),
        },
      });

      return tx.toolCall.findFirstOrThrow({ where: { id: callId, tenantId: tenantScope } });
    }, CHAIN_TX_OPTIONS);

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

export { router as dashboardToolCallRoutes };
