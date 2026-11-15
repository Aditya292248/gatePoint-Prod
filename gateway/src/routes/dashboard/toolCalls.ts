// Tool-call read status, approve and deny
import express from "express";
import { ApprovalKind } from "@prisma/client";
import { z } from "zod";

import { decide, type ApprovalDecision } from "../../approvals/decide";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { sendWebhook } from "../../utils/webhook";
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

/**
 * The pending pre-execution approval of a call in this tenant. 404 when the call is not in the
 * tenant; 409 when it has no approval to decide (calls from the removed /v1/call path).
 */
async function approvalIdForCall(callId: string, tenantId: string): Promise<string> {
  const approval = await prisma.approval.findFirst({
    where: { toolCallId: callId, tenantId, kind: ApprovalKind.PRE_EXECUTION },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (approval) return approval.id;
  const call = await prisma.toolCall.findFirst({ where: { id: callId, tenantId }, select: { id: true } });
  if (!call) {
    throw new HttpError(404, "tool_call_not_found", "Tool call not found for this tenant.");
  }
  throw new HttpError(409, "not_decidable", "This tool call has no approval to decide.");
}

function decisionRoute(decision: ApprovalDecision) {
  return asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const approvalId = await approvalIdForCall(req.params.callId, tenant.id);
    let decided;
    try {
      decided = await decide({
        tenantId: tenant.id,
        approvalId,
        decision,
        reviewer: { role: tenant.role, actor: tenant.actor },
        via: "dashboard",
      });
    } catch (error) {
      // The route is keyed by the call, so a missing approval reads as a missing call.
      if (error instanceof HttpError && error.code === "approval_not_found") {
        throw new HttpError(404, "tool_call_not_found", "Tool call not found for this tenant.");
      }
      throw error;
    }
    const { toolCall } = decided;

    // Send webhook notification asynchronously
    sendWebhook({
      event: decision === "approved" ? "approval.approved" : "approval.denied",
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
  });
}

// Approving does not run the call here: the agent's held MCP request (or its
// gatepoint_await_approval) claims and runs it, exactly once (approvals/execute.ts).
router.post(
  "/v1/dashboard/tool-calls/:callId/approve",
  authenticateRootAdmin,
  requireTenantRole("REVIEWER"),
  decisionRoute("approved"),
);

router.post(
  "/v1/dashboard/tool-calls/:callId/deny",
  authenticateRootAdmin,
  requireTenantRole("REVIEWER"),
  decisionRoute("denied"),
);

export { router as dashboardToolCallRoutes };
