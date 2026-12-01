// /mcp: the MCP streamable HTTP endpoint (protocol revision 2025-06-18 and later).
//
// Stateless: every POST gets a fresh server and transport, bound to the caller resolved by
// authenticateMcp, so no session state is kept between requests and any instance can answer.
// Responses are plain JSON, except for a tools/call that carries a progressToken: that one is
// answered as an SSE stream, so progress notifications can reach the client while the call is
// held for approval (server.ts), followed by the result. GET (server-initiated stream) and
// DELETE (end session) answer 405.
//
// Mounted before app.ts's global 10 kB JSON parser: authentication runs first, from the header
// only, and only then is the (larger) body parsed, so an unauthenticated caller can't make the
// gateway buffer a big body.
import type { IncomingMessage } from "http";
import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { asyncHandler } from "../lib/asyncHandler";
import type { ToolCallRateLimitOptions } from "../limits/rateLimit";
import type { ClientFactoryOverrides } from "../pipeline/connectorRegistry";
import { createMcpAuthMiddleware, createOAuthAccessTokenVerifier, mcpAuthOf, verifyAgentGrantToken } from "./auth";
import { createMcpServer, type McpApprovalOptions } from "./server";

import { MCP_PATH } from "./paths";

export { MCP_PATH };

// gmail.create_draft takes base64 attachments of up to 10 MB each.
const MCP_BODY_LIMIT = "16mb";

export interface McpRouterOptions {
  /** Overrides the CONNECTOR_MODE client of these connectors, by connector id (tests). */
  clients?: ClientFactoryOverrides;
  /** The OAuth audience (this gateway's /mcp URL) and where its RFC 9728 metadata is. */
  oauth: { resource: URL; protectedResourceMetadata: URL };
  /** Overrides how calls are held for approval (tests). */
  approvals?: McpApprovalOptions;
  /** Overrides the per-agent tool-call rate limits and their clock (tests). */
  rateLimits?: ToolCallRateLimitOptions;
}

/** A single tools/call request whose client asked for progress notifications. */
export function wantsProgressStream(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const message = body as { method?: unknown; params?: { _meta?: { progressToken?: unknown } } };
  const token = message.params?._meta?.progressToken;
  return message.method === "tools/call" && (typeof token === "string" || typeof token === "number");
}

function methodNotAllowed(_req: Request, res: Response): void {
  res.setHeader("Allow", "POST");
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "This MCP server is stateless: use POST." },
    id: null,
  });
}

function mcpBodyErrors(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  const status = (err as { status?: unknown; type?: unknown }).status;
  if (typeof status !== "number" || status < 400 || status >= 500 || res.headersSent) {
    next(err);
    return;
  }
  res.status(status).json({
    jsonrpc: "2.0",
    error: { code: -32700, message: status === 413 ? "The request body is too large." : "Parse error: invalid JSON." },
    id: null,
  });
}

export function createMcpRouter(options: McpRouterOptions) {
  const router = express.Router();
  const authenticateMcp = createMcpAuthMiddleware({
    verifiers: [verifyAgentGrantToken, createOAuthAccessTokenVerifier(options.oauth.resource)],
    challengeParams: () => ({ resource_metadata: options.oauth.protectedResourceMetadata.href }),
  });

  router.post(
    MCP_PATH,
    authenticateMcp,
    express.json({ limit: MCP_BODY_LIMIT }),
    asyncHandler(async (req, res) => {
      const auth = mcpAuthOf(req);
      const log = req.log.child({ component: "mcp", tenantId: auth.tenantId, agentId: auth.agentId });
      const server = createMcpServer(auth, {
        log,
        clients: options.clients,
        approvals: options.approvals,
        rateLimits: options.rateLimits,
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: !wantsProgressStream(req.body),
      });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      // The transport would read a req.auth as the SDK's AuthInfo; nothing sets one here, and req
      // is passed as a plain IncomingMessage.
      await transport.handleRequest(req as IncomingMessage, res, req.body);
    }),
  );
  router.get(MCP_PATH, authenticateMcp, methodNotAllowed);
  router.delete(MCP_PATH, authenticateMcp, methodNotAllowed);
  // A body that is not JSON or is too large: a JSON-RPC parse error, not the app's 500.
  router.use(MCP_PATH, mcpBodyErrors);

  return router;
}
