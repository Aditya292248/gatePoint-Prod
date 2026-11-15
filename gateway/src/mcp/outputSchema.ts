// The MCP `outputSchema` of each Gatepoint tool: the action's own result, or Gatepoint's status
// object when the call did not run or failed.
//
// MCP (2025-06-18 and later) says a server that declares an outputSchema MUST return
// structuredContent that conforms to it, and clients (the official TS SDK client among them)
// validate structuredContent on every result that has it, isError ones included. Gatepoint
// returns structuredContent on denied, approval_pending, failed, connection_required and
// rate_limited results so
// that agents can read the status and approval_id without parsing text, so the schema is a union:
// typed clients and Code Mode get `ActionResult | GatepointStatus`, and must check for `status`
// before using the result.
import { actionOutputSchema, type AnyActionDefinition, type JsonSchema } from "@gatepoint/connectors";

/** Every `status` server.ts puts in structuredContent when the action did not succeed. */
export const GATEPOINT_OUTCOME_STATUSES = [
  "denied",
  "approval_pending",
  "approved_running",
  "failed",
  "connection_required",
  "rate_limited",
] as const;

/**
 * structuredContent of a call that did not run (denied, approval_pending, connection_required) or
 * failed. Open to extra properties so a new field does not break clients that validate.
 */
export const GATEPOINT_STATUS_SCHEMA: JsonSchema = {
  type: "object",
  description:
    "Gatepoint did not return the action's result: the call was blocked by the user's rules (denied), is waiting for the user's approval and has not run (approval_pending), was approved and is running so may already have happened (approved_running), needs a connection (connection_required), failed, or did not run because the agent is calling tools too fast (rate_limited: wait retry_after_seconds).",
  properties: {
    status: { type: "string", enum: [...GATEPOINT_OUTCOME_STATUSES] },
    approval_id: { type: "string", description: "The approval (approval_pending, approved_running)." },
    tool_call_id: { type: "string", description: "Gatepoint's record of this call." },
    reason: { type: "string", description: "Why the call was blocked, or why a connection is needed." },
    message: { type: "string" },
    code: { type: "string", description: "The failure code (failed)." },
    connectorId: { type: "string" },
    missingScopes: { type: "array", items: { type: "string" } },
    retry_after_seconds: {
      type: "integer",
      minimum: 1,
      description: "How long to wait before calling again (rate_limited).",
    },
  },
  required: ["status"],
};

export function toolOutputSchema(action: AnyActionDefinition): JsonSchema & { type: "object" } {
  return {
    type: "object",
    description:
      'The action\'s result, or a Gatepoint status object (it has "status") when the call did not run or failed.',
    anyOf: [actionOutputSchema(action), GATEPOINT_STATUS_SCHEMA],
  };
}

/**
 * gatepoint_await_approval returns the approved action's result once it has run, so its output is
 * any action's result or a Gatepoint status object.
 */
export function awaitApprovalOutputSchema(actions: readonly AnyActionDefinition[]): JsonSchema & { type: "object" } {
  return {
    type: "object",
    description:
      'The result of the approved action once it has run, or a Gatepoint status object (it has "status") when it has not, was denied or failed.',
    anyOf: [...actions.map((action) => actionOutputSchema(action)), GATEPOINT_STATUS_SCHEMA],
  };
}
