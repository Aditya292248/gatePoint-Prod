// Worker entry. Code Mode keeps its execution log in a Durable Object facet, which the runtime
// finds through ctx.exports, so CodemodeRuntime must be exported from this module.
import { routeAgentRequest } from "agents";

export { CodemodeRuntime } from "@cloudflare/codemode";
export { CodemodeAgent } from "./agent";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export default {
  async fetch(request, env) {
    // The routes have no authentication of their own, and the Agent holds an OAuth grant to the
    // user's Gatepoint workspace: serve them on `wrangler dev` only. Before deploying, put the Worker
    // behind Cloudflare Access (or your own auth) and remove this check.
    if (!LOOPBACK_HOSTS.has(new URL(request.url).hostname)) {
      return new Response("This example only answers on localhost (wrangler dev). See its README.\n", { status: 403 });
    }
    return (
      (await routeAgentRequest(request, env)) ??
      new Response("Not found. Try GET /agents/codemode-agent/demo/connect\n", { status: 404 })
    );
  },
} satisfies ExportedHandler<Env>;
