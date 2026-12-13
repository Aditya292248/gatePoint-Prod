import express, { type Express, type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { ZodError } from "zod";

import { getConfig } from "./config";
import { gatewayRoutes } from "./routes";
import { HttpError } from "./lib/errors";
import { createRequestLogger, logger as defaultLogger, type Logger } from "./lib/logger";
import { createMcpRouter } from "./mcp/router";
import type { ToolCallRateLimitOptions } from "./limits/rateLimit";
import type { McpApprovalOptions } from "./mcp/server";
import { createOAuthServer } from "./oauth/router";
import { createRateLimiter } from "./middleware/rateLimits";
import type { ClientFactoryOverrides } from "./pipeline/connectorRegistry";
import { prisma } from "./prisma";
import { SLACK_ROUTE_PREFIX, slackRawBody } from "./slack/requests";
import { createHealthRouter } from "./routes/health";
import { ROOT_ADMIN_TOKEN_HEADER } from "./utils/rootScope";
import { CSRF_HEADER } from "./utils/sessionCookie";

export interface AppOptions {
  /**
   * Readiness probe for GET /readyz. Defaults to `SELECT 1` through Prisma. Tests pass
   * a stub so they can run without a database.
   */
  checkDb?: () => Promise<unknown>;
  /** Makes GET /readyz answer 503 once it returns true. server.ts flips it on SIGTERM. */
  isShuttingDown?: () => boolean;
  /** Base logger for request logs. Defaults to the process-wide logger. */
  logger?: Logger;
  /** Overrides the CONNECTOR_MODE client of these connectors for MCP tool calls, by connector id (tests). */
  connectorClients?: ClientFactoryOverrides;
  /** Overrides how MCP calls are held for approval (tests). */
  mcpApprovals?: McpApprovalOptions;
  /** Overrides the per-agent MCP tool-call rate limits and their clock (tests). */
  mcpRateLimits?: ToolCallRateLimitOptions;
}

const pingDatabase = () => prisma.$queryRaw`SELECT 1`;

// Small on purpose (resource exhaustion); /mcp parses its own, larger bodies.
const JSON_BODY_LIMIT = "10kb";

// Per-IP limits at the sign-in limit. Invitation secrets are long and random, but redeeming one
// signs a browser in, so the demo invitation routes are limited like sign-in.
const AUTH_RATE_LIMITED_PATHS = [
  "/v1/portal/login",
  "/v1/portal/signup",
  "/v1/portal/google",
  "/v1/demo/redeem",
  "/v1/demo/invitations",
];

/**
 * Builds the gateway's Express app: middleware, routes and error handling.
 *
 * Building the app has no side effects: it does not listen on a port, open a database
 * connection (Prisma connects lazily on the first query) or start timers. server.ts
 * does those; tests call createApp() and drive it with supertest.
 *
 * Middleware order matters: the request logger first, then helmet and the OAuth
 * authorization server before CORS.
 */
export function createApp(options: AppOptions = {}): Express {
  const config = getConfig();
  const app = express();

  app.set("trust proxy", config.trustProxy);

  // First, so every request (including CORS preflights and requests rejected by later
  // middleware) gets a request id and a completion log line.
  app.use(createRequestLogger(options.logger ?? defaultLogger));

  app.use(helmet());

  // The MCP OAuth authorization server (discovery documents, /authorize, /token, /register,
  // /revoke). Its handlers allow any origin themselves (browser-based MCP clients), so it comes
  // before the credentialed CORS below, which would answer their preflights without the headers.
  const oauth = createOAuthServer({ config, log: options.logger ?? defaultLogger });
  app.use(oauth.router);

  app.use(
    cors({
      origin: [...config.corsOrigins],
      credentials: config.corsCredentials,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", ROOT_ADMIN_TOKEN_HEADER, CSRF_HEADER],
    }),
  );

  app.use(cookieParser());

  // In-memory counters, one limiter per path and per createApp() call (single instance).
  for (const path of AUTH_RATE_LIMITED_PATHS) {
    app.use(path, createRateLimiter({ limit: config.rateLimits.portalAuthPerMinute }));
  }

  // /mcp authenticates from the Authorization header, then parses its own (larger) body, so it
  // is mounted before the global JSON parser.
  app.use(
    createMcpRouter({
      clients: options.connectorClients,
      approvals: options.mcpApprovals,
      rateLimits: options.mcpRateLimits,
      oauth: { resource: oauth.urls.resource, protectedResourceMetadata: oauth.urls.protectedResourceMetadata },
    }),
  );

  // Requests from Slack (/v1/slack/*) are signed over their raw bytes, so they are read raw
  // here and the JSON parser below skips them; see src/slack/requests.ts.
  app.use(SLACK_ROUTE_PREFIX, slackRawBody);

  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  // /health, /healthz and /readyz.
  app.use(
    createHealthRouter({
      checkDb: options.checkDb ?? pingDatabase,
      isShuttingDown: options.isShuttingDown ?? (() => false),
    }),
  );

  app.use(gatewayRoutes);

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { code: "not_found", message: "Not Found" } });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: "invalid_request",
          message: "Request body validation failed.",
          details: err.flatten(),
        },
      });
      return;
    }

    // The request logger writes res.err (with its stack) on this request's completion
    // line, at level error and tagged with the request id, so it is not logged twice.
    res.err = err instanceof Error ? err : new Error(String(err));
    res.status(500).json({ error: { code: "internal_server_error", message: "An unexpected error occurred." } });
  });

  return app;
}
