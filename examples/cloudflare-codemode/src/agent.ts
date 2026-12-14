// The Agent: one Durable Object per instance name (the README uses "demo"). It holds the OAuth
// connection to Gatepoint, the Code Mode runtime's execution log, and serves three routes under
// /agents/codemode-agent/<name>/:
//
//   GET  connect      connect to GATEPOINT_MCP_URL; redirects to Gatepoint's sign-in the first time
//   POST run          {"prompt": "..."}: one model turn with the codemode tool; returns what ran
//   GET  executions   the Code Mode runtime's recent executions (code, each tool call, result)
//
// The OAuth callback (GET callback) is handled by the Agents SDK.
import { createAnthropic } from "@ai-sdk/anthropic";
import {
  createCodemodeRuntime,
  DynamicWorkerExecutor,
  type CodemodeRuntimeHandle,
  type ProxyToolOutput,
} from "@cloudflare/codemode";
import { Agent } from "agents";
import { generateText, stepCountIs } from "ai";

import { GatepointConnector } from "./gatepoint-connector";
import { OUTCOME_KEY, type CallToolResultLike } from "./outcome";

/** The MCP server's stable id in the Agent's storage. */
const GATEPOINT_SERVER_ID = "gatepoint";

export const MODEL = "claude-sonnet-5-5";

const SYSTEM_PROMPT = `You act on the user's apps through Gatepoint, using the codemode tool: write one async arrow function that calls the \`gatepoint\` connector's methods and returns a small JSON summary. Use codemode.search() and codemode.describe() to find methods and their types.

Gatepoint applies the user's rules to every call. A call returns the action's result, or { gatepoint: { status, message, approval_id? } } when Gatepoint did not run it. Check result.gatepoint after every call:
- approval_pending: it has not run. Stop, do not call the tool again, and return the approval_id. Only when the user asks you to follow up, call gatepoint.gatepoint_await_approval({ approval_id }) for it.
- denied, expired, outcome_unknown: never retry it or work around it.
- rate_limited: stop; report retry_after_seconds.

Finish with a short answer: what ran, what is waiting for approval (with each approval_id), and what Gatepoint refused.`;

/** One codemode tool call: the Code Mode execution and each Gatepoint call it made. */
interface RunSummary {
  executionId: string;
  status: ProxyToolOutput["status"];
  result?: unknown;
  error?: string;
  calls?: Array<{ call: string; state: string; gatepoint?: unknown }>;
}

export class CodemodeAgent extends Agent<Env> {
  override onStart() {
    this.mcp.configureOAuthCallback({
      customHandler: () =>
        new Response("Connected to Gatepoint. You can close this tab and POST a prompt to .../run.\n", {
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
    });
  }

  override async onRequest(request: Request): Promise<Response> {
    const route = new URL(request.url).pathname.split("/").at(-1);
    if (route === "connect" && request.method === "GET") return this.#connect();
    if (route === "run" && request.method === "POST") return this.#run(request);
    if (route === "executions" && request.method === "GET") {
      const runtime = await this.#runtime();
      return runtime instanceof Response ? runtime : Response.json(await runtime.executions(10));
    }
    return new Response("Not found. Routes: GET connect, POST run, GET executions.\n", { status: 404 });
  }

  async #connect(): Promise<Response> {
    const server = this.getMcpServers().servers[GATEPOINT_SERVER_ID];
    // A failed server stays failed until reconnected; a reconnect also gives a fresh sign-in link.
    const result =
      server?.state === "failed"
        ? await this.reconnectMcpServer(GATEPOINT_SERVER_ID)
        : await this.addMcpServer("Gatepoint", this.env.GATEPOINT_MCP_URL, { id: GATEPOINT_SERVER_ID });
    if (result.state === "authenticating") return Response.redirect(result.authUrl, 302);
    const tools = this.mcp.listTools({ serverId: GATEPOINT_SERVER_ID }).map((tool) => tool.name);
    return Response.json({ state: result.state, tools });
  }

  /** The Code Mode runtime with the `gatepoint` connector, or a Response saying why there is none. */
  async #runtime(): Promise<CodemodeRuntimeHandle | Response> {
    await this.mcp.waitForConnections({ timeout: 10_000 });
    const server = this.getMcpServers().servers[GATEPOINT_SERVER_ID];
    const connection = this.mcp.mcpConnections[GATEPOINT_SERVER_ID];
    if (!server || !connection || server.state !== "ready") {
      const state = server ? `${server.state}${server.error ? `: ${server.error}` : ""}` : "not added";
      return new Response(`Gatepoint is not connected (${state}). Open .../connect in a browser first.\n`, {
        status: 409,
      });
    }

    return createCodemodeRuntime({
      ctx: this.ctx,
      // globalOutbound: null: the generated code cannot fetch() anything; it reaches Gatepoint only
      // through the connector.
      executor: new DynamicWorkerExecutor({ loader: this.env.LOADER, globalOutbound: null }),
      connectors: [
        new GatepointConnector(this.ctx, this.env, {
          connection,
          callTool: async (params) =>
            (await this.mcp.callTool({ serverId: GATEPOINT_SERVER_ID, ...params })) as CallToolResultLike,
        }),
      ],
    });
  }

  async #run(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { prompt?: unknown } | null;
    if (typeof body?.prompt !== "string" || body.prompt.trim() === "") {
      return new Response('Send {"prompt": "..."}.\n', { status: 400 });
    }
    const runtime = await this.#runtime();
    if (runtime instanceof Response) return runtime;

    const anthropic = createAnthropic({ apiKey: this.env.ANTHROPIC_API_KEY });
    const response = await generateText({
      model: anthropic(MODEL),
      system: SYSTEM_PROMPT,
      prompt: body.prompt,
      tools: {
        codemode: runtime.tool({
          connectorHints: { gatepoint: "the user's apps (mail, calendar, GitHub, ...) through Gatepoint" },
        }),
      },
      stopWhen: stepCountIs(6),
    });

    const runs: RunSummary[] = response.steps
      .flatMap((step) => step.toolResults)
      .map((toolResult) => summarize(toolResult.output as ProxyToolOutput));
    return Response.json({ text: response.text, runs });
  }
}

function summarize(output: ProxyToolOutput): RunSummary {
  const calls = output.calls?.map((entry) => {
    const outcome = (entry.result as Record<string, unknown> | null | undefined)?.[OUTCOME_KEY];
    return {
      call: `${entry.connector}.${entry.method}`,
      state: entry.state,
      ...(outcome ? { gatepoint: outcome } : {}),
    };
  });
  const base = { executionId: output.executionId, status: output.status, ...(calls ? { calls } : {}) };
  switch (output.status) {
    case "completed":
      return { ...base, result: output.result };
    case "paused":
      // Not expected: no gatepoint method requires Code Mode's own approval.
      return { ...base, result: output.pending };
    case "error":
      return { ...base, error: output.error };
  }
}
