// How executeAction's outcomes and rejections read to the model, as MCP tool results.
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ZodIssue } from "zod";

import type { HeldOutcome } from "../approvals/execute";
import type { HoldResult } from "../approvals/hold";
import type { RateLimitedCall } from "../limits/rateLimit";
import type { ExecuteActionError, ExecuteActionResult } from "../pipeline/executeAction";
import type { GatepointStatusContent } from "./outputSchema";

export const AWAIT_APPROVAL_TOOL_NAME = "gatepoint_await_approval";

export function text(value: string): CallToolResult["content"] {
  return [{ type: "text", text: value }];
}

/** Prefix of the last text line of an error result that has a status: `gatepoint_status: {...}`. */
export const STATUS_LINE_PREFIX = "gatepoint_status: ";

/**
 * An error result; any structuredContent is a Gatepoint status object (outputSchema.ts). The status
 * is also the text's last line, as compact JSON, for clients that keep only the text of an error:
 * Code Mode throws an Error whose message is the text and drops structuredContent.
 */
export function errorResult(message: string, structured?: GatepointStatusContent): CallToolResult {
  if (!structured) return { isError: true, content: text(message) };
  return {
    isError: true,
    content: text(`${message}\n${STATUS_LINE_PREFIX}${JSON.stringify(structured)}`),
    structuredContent: structured,
  };
}

function describeIssues(issues: readonly ZodIssue[]): string {
  return issues
    .slice(0, 10)
    .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(arguments)"}: ${issue.message}`)
    .join("; ");
}

export function rejectionResult(toolName: string, error: ExecuteActionError, connectionsUrl: string): CallToolResult {
  switch (error.code) {
    case "invalid_args":
      return errorResult(
        `The arguments for ${toolName} are invalid: ${describeIssues(error.details as ZodIssue[])}. Fix them and call ${toolName} again.`,
      );
    case "connection_required":
      return errorResult(`${error.message} Ask the user to connect it at ${connectionsUrl}, then try again.`, {
        status: "connection_required",
        ...(error.details as Record<string, unknown>),
      });
    case "upstream_failed": {
      const { code, message } = error.details as { code: string; message: string };
      const hint =
        code === "upstream_error"
          ? " Check the arguments (does what they name exist, and can the user reach it?) before trying again."
          : " It did not run; you may try again shortly.";
      return errorResult(
        `${toolName} did not run: Gatepoint could not read what it needs to check the user's rules (${message}).${hint}`,
        { status: "failed", code, message },
      );
    }
    case "unknown_action":
      return errorResult(`There is no tool called ${toolName}. Use one of the tools from tools/list.`);
    case "unknown_agent":
      return errorResult("This agent no longer exists in Gatepoint. Ask the user to set it up again.");
  }
}

export function outcomeResult(toolName: string, outcome: HeldOutcome, connectionsUrl: string): CallToolResult {
  switch (outcome.status) {
    case "succeeded": {
      const result = outcome.result as Record<string, unknown>;
      return { content: text(JSON.stringify(result)), structuredContent: result };
    }
    case "denied": {
      // code says who refused it, so an agent can tell the user's denial from a rule's block.
      const structured: GatepointStatusContent = {
        status: "denied",
        code: outcome.code,
        reason: outcome.reason,
        tool_call_id: outcome.toolCallId,
      };
      if (outcome.phase === "approval" || outcome.code === "refused") {
        return errorResult(
          `${toolName} did not run: ${outcome.reason} Do not retry it or try another way around; tell the user.`,
          structured,
        );
      }
      return errorResult(
        `Gatepoint blocked ${toolName}: ${outcome.reason}. This is the user's rule, not a temporary error: do not retry; tell the user it was blocked.`,
        structured,
      );
    }
    case "expired":
      return errorResult(
        `${toolName} did not run: ${outcome.reason} Tell the user it expired without their approval. Do not try another way around; call ${toolName} again only if the user asks you to, which asks for their approval again.`,
        { status: "expired", code: "approval_expired", reason: outcome.reason, tool_call_id: outcome.toolCallId },
      );
    case "approval_pending": {
      const structured: GatepointStatusContent = {
        status: "approval_pending",
        approval_id: outcome.approvalId,
        tool_call_id: outcome.toolCallId,
        message: "Waiting for the user's approval in Gatepoint. The action has not run.",
      };
      return {
        content: text(
          `${toolName} needs the user's approval and has not run yet (approval ${outcome.approvalId}). Tell the user it is waiting for their approval in Gatepoint; do not call ${toolName} again. To wait for the decision and get the result, call ${AWAIT_APPROVAL_TOOL_NAME} with approval_id "${outcome.approvalId}".`,
        ),
        structuredContent: structured,
      };
    }
    case "failed": {
      if (outcome.code === "outcome_unknown") {
        return errorResult(
          `${toolName} may or may not have happened: ${outcome.message} Do not call ${toolName} again. Tell the user, so they can check (for example, Gmail's Sent folder or the GitHub repository) before anyone tries it again.`,
          { status: "outcome_unknown", code: outcome.code, message: outcome.message, tool_call_id: outcome.toolCallId },
        );
      }
      const hint =
        outcome.code === "connection_required"
          ? ` Ask the user to reconnect the account at ${connectionsUrl}.`
          : outcome.code === "upstream_timeout"
            ? " It may or may not have happened: check before trying again."
            : "";
      return errorResult(`${toolName} failed: ${outcome.message}${hint}`, {
        status: "failed",
        code: outcome.code,
        tool_call_id: outcome.toolCallId,
      });
    }
  }
}

/**
 * What a held call (tools/call or gatepoint_await_approval) answers. When the hold ran out after
 * the user approved, the call may be running or done already, so it must never read as "has not
 * run" (the agent could call the tool again and send twice).
 */
export function heldResult(
  toolName: string,
  held: HoldResult,
  pending: Extract<ExecuteActionResult, { status: "approval_pending" }>,
  connectionsUrl: string,
): CallToolResult {
  if (held.outcome) return outcomeResult(toolName, held.outcome, connectionsUrl);
  if (!held.approved) return outcomeResult(toolName, pending, connectionsUrl);
  const structured: GatepointStatusContent = {
    status: "approved_running",
    approval_id: pending.approvalId,
    tool_call_id: pending.toolCallId,
    message: "Approved and running in Gatepoint. It may already have happened.",
  };
  return {
    content: text(
      `The user approved ${toolName} and Gatepoint is running it (approval ${pending.approvalId}); it may already have happened. Do not call ${toolName} again. Call ${AWAIT_APPROVAL_TOOL_NAME} with approval_id "${pending.approvalId}" to get the result.`,
    ),
    structuredContent: structured,
  };
}

/** A call refused by the per-agent rate limit (limits/rateLimit.ts): it did not run. */
export function rateLimitedResult(toolName: string, limited: RateLimitedCall): CallToolResult {
  const seconds = limited.retryAfterSeconds;
  const wait = `${seconds} second${seconds === 1 ? "" : "s"}`;
  const which = limited.bucket === "write" ? "actions that send or change things" : "tool calls";
  return errorResult(
    `Rate limited by Gatepoint: try again in ${wait}. ${toolName} did not run: this agent is making ${which} faster than Gatepoint allows. Wait at least ${wait} before calling again, and do not call tools in a tight loop.`,
    {
      status: "rate_limited",
      retry_after_seconds: seconds,
      message: `Too many ${which}. Wait ${wait}, then try again.`,
    },
  );
}
