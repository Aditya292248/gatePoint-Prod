// The `gatepoint` connector: every tool Gatepoint lists becomes a typed method on the `gatepoint`
// global inside the Code Mode sandbox (gatepoint.gmail_search_messages, gatepoint.gmail_forward,
// gatepoint.gatepoint_await_approval, ...). Calls go through the Agent's MCP connection, so the
// sandbox never sees a token or a URL.
//
// Code Mode's own durable approvals are not used: no tool is marked requiresApproval. Gatepoint
// decides which calls run, and a call it holds comes back as `{ gatepoint: { status:
// "approval_pending", approval_id } }` right away (hold_ms 0) instead of blocking the sandbox.
import { McpConnector, type ConnectorTool, type ConnectorTools, type McpConnectionLike } from "@cloudflare/codemode";

import { OUTCOME_KEY, readGatepointResult, withOutcomeSchema, type CallToolResultLike } from "./outcome";

/** Request `_meta` keys Gatepoint reads on tools/call. */
export const HOLD_MS_META = "dev.gatepoint/hold_ms";
export const EXECUTION_ID_META = "dev.gatepoint/execution_id";

export interface GatepointCallParams {
  name: string;
  arguments?: Record<string, unknown>;
  _meta: Record<string, unknown>;
}

export interface GatepointConnectorOptions {
  /** The Agents SDK connection to Gatepoint (its tool list and server instructions). */
  connection: Pick<McpConnectionLike, "instructions" | "tools">;
  /** Sends tools/call to Gatepoint, `_meta` included (the Agent wraps this.mcp.callTool). */
  callTool: (params: GatepointCallParams) => Promise<CallToolResultLike>;
}

const INSTRUCTIONS = `Gatepoint runs every call under the user's rules and holds the app credentials. A call returns the action's result, or { ${OUTCOME_KEY}: { status, message, approval_id?, retry_after_seconds? } } when Gatepoint did not return it. Check result.${OUTCOME_KEY} after every call, before using the result:
- approval_pending: it has NOT run; a person must approve it in Gatepoint. Stop: do not call the tool again, and return { approval_id } with what you found so far. In a later run, gatepoint.gatepoint_await_approval({ approval_id }) returns the outcome (approval_pending again while nobody has decided); it never runs the action twice.
- approved_running: approved and running; it may already have happened. Never call the tool again; use gatepoint_await_approval.
- denied, expired: it did not run, by the user's rule or decision. Never retry it or work around it; return the status.
- outcome_unknown: it may have happened. Never retry it.
- rate_limited: it did not run. Stop and return retry_after_seconds; do not loop.
- connection_required, failed: return the message so the user can fix it.
Make calls one at a time (await each one).`;

export class GatepointConnector extends McpConnector<Env> {
  readonly #options: GatepointConnectorOptions;

  constructor(ctx: DurableObjectState, env: Env, options: GatepointConnectorOptions) {
    super(ctx, env);
    this.#options = options;
  }

  override name() {
    return "gatepoint";
  }

  protected override instructions() {
    return INSTRUCTIONS;
  }

  protected override createConnection(): McpConnectionLike {
    const { connection, callTool } = this.#options;
    return {
      name: "gatepoint",
      instructions: connection.instructions,
      tools: connection.tools,
      // Only used by the base class's execute, which tools() below replaces.
      client: { callTool: (params) => callTool({ ...params, _meta: {} }) },
    };
  }

  /** The base class's tools, each sending Gatepoint's `_meta` and returning Gatepoint's statuses as values. */
  protected override async tools(): Promise<ConnectorTools> {
    const derived = await super.tools();
    const out: ConnectorTools = {};
    for (const mcpTool of await this.fetchTools()) {
      const name = this.toolName(mcpTool);
      const tool = derived[name];
      if (!tool) continue;
      out[name] = {
        ...tool,
        outputSchema: withOutcomeSchema(tool.outputSchema) as ConnectorTool["outputSchema"],
        execute: (args, ctx) => this.#call(mcpTool.name, args, ctx?.executionId),
      };
    }
    return out;
  }

  async #call(toolName: string, args: unknown, executionId: string | undefined): Promise<unknown> {
    const result = await this.#options.callTool({
      name: toolName,
      arguments: (args ?? {}) as Record<string, unknown>,
      _meta: {
        // Answer approval_pending at once instead of holding the call (and the sandbox) open.
        [HOLD_MS_META]: 0,
        // One Code Mode run; reserved for grouping a run's calls in Gatepoint.
        ...(executionId ? { [EXECUTION_ID_META]: executionId } : {}),
      },
    });
    const read = readGatepointResult(result);
    switch (read.kind) {
      case "result":
        return read.value;
      case "outcome":
        return { [OUTCOME_KEY]: read.outcome };
      case "error":
        // Not a Gatepoint decision (invalid arguments, an unknown tool): the script may fix and retry.
        throw new Error(`${toolName}: ${read.message}`);
    }
  }
}
