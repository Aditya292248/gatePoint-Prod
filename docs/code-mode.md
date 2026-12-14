# Gatepoint with Cloudflare Code Mode

[Code Mode](https://github.com/cloudflare/agents/tree/main/packages/codemode) (`@cloudflare/codemode`) has the model write a short TypeScript script instead of making one tool call at a time. The script calls each MCP tool as a typed method (`gatepoint.gmail_search_messages({ query })`) and runs in a sandboxed Worker.

Code Mode sandboxes the code; Gatepoint decides which actions run. The sandbox limits what the script itself can reach, and every connector call that reaches Gatepoint is still checked against the user's Allow, Ask and Block rules, held for approval when the rules say Ask, run with credentials the script never sees, and audited. A script that loops or misbehaves is stopped by those rules and by the per-agent rate limit, not by the script's own good behaviour.

## Connect a Code Mode agent

Gatepoint is an ordinary MCP server at `<PUBLIC_BASE_URL>/mcp` with OAuth, so an [Agents SDK](https://developers.cloudflare.com/agents/) agent connects to it like any other remote MCP server and wraps the connection in an `McpConnector`:

```ts
import { McpConnector, type McpConnectionLike } from "@cloudflare/codemode";

export class GatepointConnector extends McpConnector<Env> {
  constructor(
    ctx: ExecutionContext,
    env: Env,
    private conn: McpConnectionLike,
  ) {
    super(ctx, env);
  }

  name() {
    return "gatepoint";
  }

  protected createConnection(): McpConnectionLike {
    const conn = this.conn;
    return {
      name: conn.name,
      instructions: conn.instructions,
      tools: conn.tools,
      client: {
        // Answer approval_pending at once instead of holding the 60 s sandbox (see below). The
        // Agents SDK connection's client is the MCP SDK Client, which sends `_meta` as given.
        callTool: (params) => {
          const withHold = { ...params, _meta: { "dev.gatepoint/hold_ms": 0 } };
          return conn.client.callTool(withHold);
        },
      },
    };
  }
}
```

In the agent, `await this.addMcpServer("gatepoint", "https://gatepoint.example.com/mcp")` starts the OAuth flow: it returns an `authUrl` for the user to open, which shows Gatepoint's consent screen (sign in, connect accounts, **Allow**). Once the connection is ready, pass `this.mcp.mcpConnections[id]` to `GatepointConnector` and the connector to `createCodemodeRuntime({ connectors: [...] })`. Gatepoint's server instructions reach the model through the connector's description.

Leave `requiresApproval` off Gatepoint's tools: Gatepoint already asks the user when their rules say Ask, and marking a tool there too would ask twice.

## Request `_meta` keys

- `dev.gatepoint/hold_ms`: how long, in milliseconds, to hold a call that needs approval before answering `approval_pending`, on `tools/call` and on `gatepoint_await_approval`. An integer from 0 to 55000. It can only shorten the gateway's hold (`APPROVAL_HOLD_MS`, 45 s by default), never lengthen it; any other value is ignored. With 0, an Ask call answers `approval_pending` at once. Code Mode's sandbox times out after 60 s, so one default hold uses most of a script's time and two time it out.
- `dev.gatepoint/execution_id`: reserved for grouping a script's calls into one execution in a later change. Ignored for now.

## The status contract

A result with a `status` is Gatepoint's, not the action's: the action did not run, or did not finish. The statuses are `denied`, `approval_pending`, `approved_running`, `expired`, `failed`, `outcome_unknown`, `connection_required` and `rate_limited` (the tools' `outputSchema` lists them).

- `approval_pending` and `approved_running` are ordinary results. Code Mode returns their `structuredContent`, so the script sees `{ status, approval_id, tool_call_id, message }`.
- Every other status is an error result (`isError: true`). Code Mode turns an error result into a thrown `Error` whose message is the result's text, and drops `structuredContent`. So the last line of the text repeats the status as compact JSON:

  ```text
  gmail_forward did not run: The user denied this request. Do not retry it or try another way around; tell the user.
  gatepoint_status: {"status":"denied","code":"approval_denied","reason":"The user denied this request.","tool_call_id":"..."}
  ```

  A script reads it with:

  ```ts
  const gatepointStatus = (error: unknown) => {
    const line = (error instanceof Error ? error.message : "").split("\n").pop() ?? "";
    return line.startsWith("gatepoint_status: ") ? JSON.parse(line.slice("gatepoint_status: ".length)) : null;
  };
  ```

What a script should do with each:

- `approval_pending`: stop and return the `approval_id` to the user. Do not loop on `gatepoint_await_approval` inside the script; call it in a later turn, after the user has decided.
- `denied`, `expired`, `outcome_unknown`: never retry. `outcome_unknown` may have happened (an email may have been sent).
- `rate_limited`: wait `retry_after_seconds` before the next call.

## Use the durable runtime's `replay: "log"`

Code Mode's durable runtime (`createCodemodeRuntime`) records each call's result in a log and, when a paused run resumes, serves earlier calls from that log instead of calling them again. That is the default, `replay: "log"`; keep it for Gatepoint's tools. `replay: "reexecute"` re-sends the call on every resume, so a resumed script would send the same email or create the same issue again, or ask the user to approve it again. Gatepoint holds every approved call to exactly one run, but a re-sent call is a new call.
