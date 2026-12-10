// POST /v1/dashboard/tool-calls/:callId/approve and /deny
import express from "express";
import { ApprovalKind } from "@prisma/client";

import { decide, type ApprovalDecision } from "../../approvals/decide";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { sendWebhook } from "../../utils/webhook";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { logger } from "../../lib/logger";

const router = express.Router();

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
    }).catch((error) => {
      logger.error(
        { err: error instanceof Error ? error.message : String(error) },
        "Failed to send the approval webhook",
      );
    });

    res.json({ success: true, toolCall });
  });
}

// Approving does not run the call here: the agent's held MCP request (or its
// gatepoint_await_approval) claims and runs it, exactly once (approvals/execute.ts).
// Any member may reach these: decide() lets a reviewer decide an admin-imposed Ask (never their
// own) and only the person decide their own self-imposed Ask.
router.post(
  "/v1/dashboard/tool-calls/:callId/approve",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  decisionRoute("approved"),
);

router.post(
  "/v1/dashboard/tool-calls/:callId/deny",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  decisionRoute("denied"),
);

export { router as dashboardToolCallRoutes };
