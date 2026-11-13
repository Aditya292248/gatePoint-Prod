// Loads gateway/.env into process.env before `logger` below reads LOG_LEVEL and
// NODE_ENV. Without it, values set only in .env would be ignored, because this module
// is imported before getConfig() loads .env. Variables already set are not overridden.
import "dotenv/config";
import { randomUUID } from "crypto";
import { createRequire } from "module";
import type { IncomingMessage, ServerResponse } from "http";
import type { Request } from "express";
import { pino, type DestinationStream, type Logger, type LoggerOptions } from "pino";
import { pinoHttp, type HttpLogger } from "pino-http";

export type { Logger };

export const REQUEST_ID_HEADER = "X-Request-Id";

/**
 * Headers that carry credentials. Paths are relative to the logged object: pino-http
 * logs the request as `req` and the response as `res`.
 */
const SECRET_HEADERS = [
  "authorization",
  "cookie",
  "x-root-admin-token",
  "x-tenant-api-key",
  "x-csrf-token",
  "x-gatepoint-signature",
  "x-conduit-signature",
  "x-slack-signature",
];

/**
 * Credential fields (OAuth token responses, vault secrets) censored wherever they appear
 * at the top level of a log object or one level down, e.g. `{ secret }` or
 * `{ tokens: { refreshToken } }`. The vault never logs these; this is the backstop.
 */
const SECRET_FIELDS = [
  "refreshToken",
  "refresh_token",
  "accessToken",
  "access_token",
  "idToken",
  "id_token",
  "secret",
  "authorization",
  "botToken",
  "bot_token",
];

/**
 * Query parameters that carry credentials or one-time codes (the Google OAuth callback's
 * `code` and `state`). Censored in the logged `req.query` and in the logged URL.
 */
const SECRET_QUERY_PARAMS = ["code", "state", "token", "access_token", "refresh_token", "id_token", "client_secret"];

export const REDACT_PATHS = [
  ...SECRET_HEADERS.map((header) => `req.headers["${header}"]`),
  ...SECRET_QUERY_PARAMS.map((param) => `req.query.${param}`),
  ...SECRET_FIELDS.flatMap((field) => [field, `*.${field}`]),
  // Login responses set the gp_session cookie. The request logger below logs only the
  // response status, so this applies if response headers are ever logged again.
  'res.headers["set-cookie"]',
];

/**
 * True when pino-pretty is installed. It is a dev dependency, so the Docker image
 * (installed with --prod) does not have it even if NODE_ENV is not "production".
 */
function prettyAvailable(): boolean {
  try {
    createRequire(import.meta.url).resolve("pino-pretty");
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds the gateway's base logger. Reads NODE_ENV and LOG_LEVEL straight from
 * process.env rather than from config.ts, because the logger must work before the
 * config is validated (to report that validation failed).
 *
 * - production: JSON lines on stdout, level LOG_LEVEL or "info".
 * - test (vitest sets NODE_ENV=test): silent unless LOG_LEVEL is set.
 * - anything else: pretty-printed through pino-pretty when it is installed.
 *
 * Pass `destination` to capture output (tests); it disables pretty-printing.
 */
export function createLogger(options: { level?: string; destination?: DestinationStream } = {}): Logger {
  const nodeEnv = process.env.NODE_ENV;
  const level = options.level ?? process.env.LOG_LEVEL ?? (nodeEnv === "test" ? "silent" : "info");

  const base: LoggerOptions = {
    level,
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
  };

  if (options.destination) {
    return pino(base, options.destination);
  }

  if (nodeEnv !== "production" && nodeEnv !== "test" && prettyAvailable()) {
    return pino({
      ...base,
      transport: { target: "pino-pretty", options: { translateTime: "SYS:HH:MM:ss.l", ignore: "pid,hostname" } },
    });
  }

  return pino(base);
}

/** The process-wide logger. */
export const logger = createLogger();

// Letters, digits and . _ : - only, at most 64 characters: enough for UUIDs and
// common tracing ids, and nothing that could break a log line or a response header.
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;

/** Reuses a caller's X-Request-Id when it is a safe short string; otherwise makes a new one. */
export function resolveRequestId(incoming: string | string[] | undefined): string {
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value && SAFE_REQUEST_ID.test(value) ? value : randomUUID();
}

const SECRET_QUERY_PARAM_SET = new Set(SECRET_QUERY_PARAMS);

/** The URL with the values of SECRET_QUERY_PARAMS replaced by [REDACTED]. */
export function scrubUrl(url: string): string {
  const queryStart = url.indexOf("?");
  if (queryStart < 0) {
    return url;
  }
  const params = new URLSearchParams(url.slice(queryStart + 1));
  let changed = false;
  for (const key of new Set(params.keys())) {
    if (SECRET_QUERY_PARAM_SET.has(key.toLowerCase())) {
      params.set(key, "[REDACTED]");
      changed = true;
    }
  }
  return changed ? `${url.slice(0, queryStart)}?${params.toString()}` : url;
}

/** Probe paths log at debug when they succeed, so container healthchecks do not flood the log. */
const PROBE_PATHS = new Set(["/health", "/healthz", "/readyz"]);

/** The matched route pattern (e.g. /v1/agents/:agentId), or undefined when no route matched. */
function matchedRoute(req: IncomingMessage): string | undefined {
  const expressReq = req as Request;
  return expressReq.route ? `${expressReq.baseUrl}${expressReq.route.path}` : undefined;
}

/**
 * Request logging middleware. Gives each request an id (req.id, echoed in the
 * X-Request-Id response header), exposes a request-scoped logger as req.log, and
 * writes one line per response with method, url, matched route, status and
 * duration (responseTime, in ms).
 *
 * An error handler that sets `res.err` gets that error logged on the same line.
 */
export function createRequestLogger(baseLogger: Logger): HttpLogger {
  return pinoHttp({
    logger: baseLogger,
    genReqId: (req: IncomingMessage, res: ServerResponse) => {
      const id = resolveRequestId(req.headers["x-request-id"]);
      res.setHeader(REQUEST_ID_HEADER, id);
      return id;
    },
    // Request headers stay (redacted above); response headers are mostly helmet's
    // fixed security headers and would only bloat every line.
    serializers: {
      // pino-http passes the standard serialized request; only its URL needs scrubbing.
      req: (req: { url?: string }) => (req.url ? { ...req, url: scrubUrl(req.url) } : req),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
    customProps: (req) => ({ route: matchedRoute(req) }),
    customLogLevel: (req, res, err) => {
      const path = (req.url ?? "").split("?")[0];
      if (PROBE_PATHS.has(path) && !err) {
        // A 503 from /readyz is an expected answer (database down, shutting down),
        // not a gateway bug; the readiness check logs its cause separately.
        return res.statusCode >= 400 ? "warn" : "debug";
      }
      if (err || res.statusCode >= 500) {
        return "error";
      }
      return res.statusCode >= 400 ? "warn" : "info";
    },
    customSuccessMessage: (req, res) =>
      `${req.method} ${matchedRoute(req) ?? scrubUrl(req.url ?? "")} ${res.statusCode}`,
    customErrorMessage: (req, res) => `${req.method} ${matchedRoute(req) ?? scrubUrl(req.url ?? "")} ${res.statusCode}`,
  });
}
