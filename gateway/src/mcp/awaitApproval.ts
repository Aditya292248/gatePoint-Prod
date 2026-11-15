// gatepoint_await_approval: after tools/call answered approval_pending, the agent calls this with
// the approval_id to wait again (as long as tools/call holds) and get the outcome. An approved
// call that nobody has run yet is run here, through the same claim as the held tools/call
// (approvals/execute.ts), so racing callers never run it twice.
//
// Only the grant the call was made through can wait on it: the approval must belong to the
// caller's tenant and agent, and its call to the caller's user. Anything else, including an id
// that does not exist, gets the same answer, so another grant learns nothing about it.
import { mcpToolName } from "@gatepoint/connectors";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { holdForOutcome, type HoldOptions } from "../approvals/hold";
import { CONNECTOR_MANIFESTS, findConnectorAction } from "../pipeline/executeAction";
import { prisma } from "../prisma";
import type { McpAuthContext } from "./auth";
import { awaitApprovalOutputSchema } from "./outputSchema";
import { AWAIT_APPROVAL_TOOL_NAME, errorResult, heldResult } from "./results";

export const AWAIT_APPROVAL_TOOL = Object.freeze({
  name: AWAIT_APPROVAL_TOOL_NAME,
  title: "Wait for the user's approval",
  description:
    "Waits for the user to approve or deny a call that returned approval_pending, then returns what happened: the action's result if they approved (Gatepoint runs it then, once), or that it was denied. If they have not decided yet it returns approval_pending again: tell the user and call this again later. Never call the original tool again instead.",
  inputSchema: {
    type: "object",
    properties: {
      approval_id: { type: "string", description: "The approval_id from the approval_pending result." },
    },
    required: ["approval_id"],
    additionalProperties: false,
  },
  outputSchema: awaitApprovalOutputSchema(
    CONNECTOR_MANIFESTS.flatMap((manifest) => manifest.actions),
  ) as Tool["outputSchema"],
  // Not read-only: it runs the approved action. Idempotent: calling it again never runs it twice.
  annotations: {
    title: "Wait for the user's approval",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
} satisfies Tool);

const argsSchema = z
  .object({
    approval_id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/),
  })
  .strict();

const notFound = (): CallToolResult =>
  errorResult(
    "There is no approval with that approval_id for you. Use the approval_id from an approval_pending result of your own call.",
  );

export async function awaitApproval(
  auth: McpAuthContext,
  rawArgs: unknown,
  hold: HoldOptions,
  connectionsUrl: string,
): Promise<CallToolResult> {
  const parsed = argsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return errorResult(
      `The arguments for ${AWAIT_APPROVAL_TOOL_NAME} are invalid: pass {"approval_id": "<the approval_id from approval_pending>"}.`,
    );
  }

  const approval = await prisma.approval.findFirst({
    where: {
      id: parsed.data.approval_id,
      tenantId: auth.tenantId,
      agentId: auth.agentId,
      toolCall: { userId: auth.userId },
    },
    select: { id: true, toolCall: { select: { id: true, toolId: true, actionId: true } } },
  });
  if (!approval?.toolCall) {
    hold.log.info({ tenantId: auth.tenantId, agentId: auth.agentId }, "await_approval for an unknown approval");
    return notFound();
  }

  const actionId = approval.toolCall.actionId ?? approval.toolCall.toolId;
  const action = findConnectorAction(actionId);
  const toolName = action ? mcpToolName(action) : actionId;
  const held = await holdForOutcome({ tenantId: auth.tenantId, approvalId: approval.id }, hold);
  return heldResult(
    toolName,
    held,
    {
      status: "approval_pending",
      approvalId: approval.id,
      reason: "Waiting for the user's approval.",
      toolCallId: approval.toolCall.id,
      actionId,
    },
    connectionsUrl,
  );
}
