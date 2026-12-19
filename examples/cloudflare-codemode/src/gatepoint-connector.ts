// The `gatepoint` connector: every tool Gatepoint lists becomes a typed method on the `gatepoint`
// global inside the Code Mode sandbox (gatepoint.gmail_search_messages, gatepoint.gmail_forward,
// gatepoint.gatepoint_await_approval, ...). Calls go through the Agent's MCP connection, so the
// sandbox never sees a token or a URL.
//
// Code Mode's own durable approvals are not used: no tool is marked requiresApproval. Gatepoint
// decides which calls run, and a call it holds comes back as { status: "approval_pending",
// approval_id } right away (hold_ms 0) instead of blocking the sandbox.
import { McpConnector, type ConnectorTools, type McpConnectionLike } from "@cloudflare/codemode";

import { toSandboxValue, type CallToolResultLike } from "./outcome";

export interface GatepointCallParams {
  name: string;
  arguments?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

const INSTRUCTIONS = `Gatepoint runs every call under the user's rules and holds the app credentials. A call returns the action's result, or Gatepoint's status object { status, approval_id?, reason?, retry_after_seconds? } when the action did not run. Check for a Gatepoint status after every call:
- approval_pending: it has NOT run; a person must approve it in Gatepoint. Stop: do not call the tool again, and return { approval_id } with what you found so far. In a later run, gatepoint.gatepoint_await_approval({ approval_id }) returns the outcome; it never runs the action twice.
- approved_running: approved and running; never call the tool again.
- denied, expired, outcome_unknown: never retry it or work around it; return the status.
- rate_limited: stop and return retry_after_seconds.
- connection_required, failed: return the status so the user can fix it.
Make calls one at a time (await each one).`;

export class GatepointConnector extends McpConnector<Env> {
  constructor(
    ctx: DurableObjectState,
    env: Env,
    private readonly connection: McpConnectionLike,
    private readonly callTool: (params: GatepointCallParams) => Promise<CallToolResultLike>,
  ) {
    super(ctx, env);
  }

  override name() {
    return "gatepoint";
  }

  protected override instructions() {
    return INSTRUCTIONS;
  }

  protected override createConnection(): McpConnectionLike {
    return this.connection;
  }

  /** The base class's tools, each sending Gatepoint's `_meta` and returning Gatepoint's statuses as values. */
  protected override async tools(): Promise<ConnectorTools> {
    const tools = await super.tools();
    for (const mcpTool of await this.fetchTools()) {
      const name = this.toolName(mcpTool);
      const tool = tools[name];
      if (!tool) continue;
      tools[name] = {
        ...tool,
        execute: async (args, ctx) =>
          toSandboxValue(
            await this.callTool({
              name: mcpTool.name,
              arguments: (args ?? {}) as Record<string, unknown>,
              _meta: {
                // Answer approval_pending at once instead of holding the call (and the 60 s sandbox).
                "dev.gatepoint/hold_ms": 0,
                // The Code Mode run; reserved for grouping a run's calls in Gatepoint.
                ...(ctx?.executionId ? { "dev.gatepoint/execution_id": ctx.executionId } : {}),
              },
            }),
          ),
      };
    }
    return tools;
  }
}
