// Same MCP client as examples/inbox-agent/src/gatepoint.ts (each example stands alone, so it is copied).
// The MCP side of the demo: connect to Gatepoint's /mcp with an agent grant token, call a tool, and
// read the gateway's structured outcome. Nothing here knows about GitHub credentials or policies; the
// gateway holds the credential and decides what each call may do.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/**
 * What happened to one tool call, as the gateway reports it:
 * - executed: the gateway ran it and returned the result;
 * - withheld: the gateway ran it, but returned no result: a response rule withheld it, or it failed
 *   the result schema (result_invalid). The action did happen;
 * - blocked: Gatepoint refused it before anyone was asked (a Block rule, or too many approvals
 *   already waiting), and nothing ran;
 * - denied: a person denied it in Gatepoint, and nothing ran;
 * - approval_pending: an Ask rule is holding it for a person to approve, and nothing has run yet;
 * - approved_running: a person approved it and the gateway is running it; it may already have happened;
 * - expired: nobody approved it in time, and nothing ran;
 * - outcome_unknown: the gateway stopped mid-call, or the upstream call timed out, so it may or may
 *   not have happened; it is never retried;
 * - connection_required: the user has no usable connection for the tool (GitHub here);
 * - failed: the call did not complete, so nothing happened (code says why);
 * - rate_limited: the agent called tools faster than the gateway allows, and nothing ran (wait
 *   structured.retry_after_seconds before calling again);
 * - error: anything else the gateway refused (an unknown tool, invalid arguments).
 */
export type Outcome =
  | "executed"
  | "withheld"
  | "blocked"
  | "denied"
  | "approval_pending"
  | "approved_running"
  | "expired"
  | "outcome_unknown"
  | "connection_required"
  | "failed"
  | "rate_limited"
  | "error";

export interface ToolCallRecord {
  tool: string;
  args: Record<string, unknown>;
  outcome: Outcome;
  /** The text the gateway returned (the result as JSON, or its explanation). */
  text: string;
  /** structuredContent: the action's result, or {status, reason, approval_id, ...} when it did not run. */
  structured: Record<string, unknown> | undefined;
}

/** Gateway statuses that read as themselves; denied and failed depend on their code. */
const GATEWAY_STATUSES: readonly Outcome[] = [
  "approval_pending",
  "approved_running",
  "expired",
  "outcome_unknown",
  "connection_required",
  "rate_limited",
];

export function textOf(result: CallToolResult): string {
  return result.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}

/** Reads the outcome from a tools/call result. A result without a gateway status is the action's output. */
export function outcomeOf(result: CallToolResult): Outcome {
  const status = result.structuredContent?.status;
  const code = result.structuredContent?.code;
  if (status === "denied") {
    // Only a person's denial is "denied"; a gateway that does not say who refused gets "blocked".
    if (code === "approval_denied") return "denied";
    return code === "response_withheld" ? "withheld" : "blocked";
  }
  if (status === "failed") {
    // upstream_timeout: the change may have happened. result_invalid: it happened (the call is
    // stored as SUCCEEDED); only its result did not match the schema.
    if (code === "upstream_timeout") return "outcome_unknown";
    return code === "result_invalid" ? "withheld" : "failed";
  }
  if (typeof status === "string" && (GATEWAY_STATUSES as readonly string[]).includes(status)) {
    return status as Outcome;
  }
  return result.isError ? "error" : "executed";
}

/** The gateway's MCP endpoint for a base URL such as http://localhost:3000. */
export function mcpUrlFor(gatepointUrl: string): URL {
  const base = new URL(gatepointUrl);
  base.pathname = `${base.pathname.replace(/\/+$/, "")}/mcp`;
  base.search = "";
  base.hash = "";
  return base;
}

export interface GatepointConnection {
  client: Client;
  /** Calls one tool and records the gateway's outcome. Never throws for a refused call. */
  call(tool: string, args: Record<string, unknown>): Promise<ToolCallRecord>;
  close(): Promise<void>;
}

/** Opens an MCP session to <gatepointUrl>/mcp, authenticated with an agent grant token (gp_agt_...). */
export async function connectToGatepoint(options: {
  gatepointUrl: string;
  token: string;
}): Promise<GatepointConnection> {
  const client = new Client({ name: "gatepoint-repo-agent", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(mcpUrlFor(options.gatepointUrl), {
    requestInit: { headers: { Authorization: `Bearer ${options.token}` } },
  });
  await client.connect(transport);

  return {
    client,
    async call(tool, args) {
      const result = (await client.callTool({ name: tool, arguments: args })) as CallToolResult;
      return {
        tool,
        args,
        outcome: outcomeOf(result),
        text: textOf(result),
        structured: result.structuredContent,
      };
    },
    close: () => client.close(),
  };
}
