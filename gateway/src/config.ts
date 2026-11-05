import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { parseCorsOrigins, parsePositiveInt, parseTrustProxy } from "./utils/httpConfig";
import { parseAllowedIps } from "./utils/rootScope";

/**
 * Gateway configuration: every environment variable the gateway reads at startup,
 * validated once and exposed as one frozen, typed object.
 *
 * `env.ts` still exports the individual values (`env`, `port`, `corsOrigins`, ...)
 * that route code imports today; it now reads them from here.
 */

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_SECRET: z.string().min(1, "JWT_SECRET is required"),
  PORT: z.string().optional(),
  GW_CA_ED25519_PRIVATE_B64: z.string().optional(),
  GW_CA_ED25519_PUBLIC_B64: z.string().optional(),
  ROOT_ADMIN_TOKEN: z.string().min(1, "ROOT_ADMIN_TOKEN is required for tenant creation"),
  ROOT_ADMIN_ALLOWED_IPS: z.string().optional(),
  OPENAI_API_KEY: z.string().min(1, "OPENAI_API_KEY is required for dashboard summaries"),
  WEBHOOK_URL: z.string().url().optional(),
  WEBHOOK_SECRET: z.string().optional(),
  CORS_ORIGINS: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  RATE_LIMIT_PORTAL_AUTH_PER_MIN: z.string().optional(),
  RATE_LIMIT_AGENT_AUTH_PER_MIN: z.string().optional(),
  COOKIE_SECURE: z.string().optional(),
  SHUTDOWN_TIMEOUT_MS: z.string().optional(),
  SHUTDOWN_DRAIN_DELAY_MS: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

// The web-ui sends credentials, so CORS is always configured with credentials: true.
export const CORS_CREDENTIALS = true;

export const DEFAULT_PORT = 3000;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

export interface Config {
  /** The validated raw variables, for code that reads a string directly. */
  readonly env: Readonly<Env>;
  readonly port: number;
  readonly corsOrigins: readonly string[];
  readonly corsCredentials: boolean;
  /** Value for app.set("trust proxy", ...). */
  readonly trustProxy: boolean | number | string;
  /**
   * Force the Secure attribute on portal cookies even when the request looks like plain
   * HTTP (e.g. TLS terminated by a proxy that TRUST_PROXY does not cover). HTTPS requests
   * always get Secure. Default false so local http dev works.
   */
  readonly cookieSecure: boolean;
  /**
   * Client IPs (as Express reports req.ip, so TRUST_PROXY applies) allowed to use
   * ROOT_ADMIN_TOKEN. Empty means no restriction.
   */
  readonly rootAdminAllowedIps: readonly string[];
  readonly rateLimits: Readonly<{ portalAuthPerMinute: number; agentAuthPerMinute: number }>;
  /** How long graceful shutdown waits for in-flight requests before exiting 1. */
  readonly shutdownTimeoutMs: number;
  /**
   * How long the server keeps serving after SIGTERM, with /readyz answering 503, before
   * it stops accepting connections. 0 (the default) closes immediately; behind a load
   * balancer, set it to at least the readiness probe interval.
   */
  readonly shutdownDrainDelayMs: number;
}

/** Thrown when the environment is invalid; `issues` has one entry per problem. */
export class ConfigError extends Error {
  constructor(public readonly issues: readonly string[]) {
    super(
      [
        `Invalid gateway configuration (${issues.length} problem${issues.length === 1 ? "" : "s"}):`,
        ...issues.map((issue) => `  - ${issue}`),
        "Set these in gateway/.env (see gateway/.env.example) or in the environment.",
      ].join("\n"),
    );
    this.name = "ConfigError";
  }
}

function describeZodIssue(issue: z.ZodIssue): string {
  const name = issue.path.join(".");
  // A variable that is not set at all fails the string type check before min(1)
  // runs, and zod's message for that is just "Required".
  if (issue.code === "invalid_type" && issue.received === "undefined") {
    return `${name} is required but not set`;
  }
  return issue.message.startsWith(name) ? issue.message : `${name}: ${issue.message}`;
}

/**
 * Validates `source` and builds the config. Collects every problem before throwing,
 * so one failed start lists all variables that need fixing, not just the first.
 * Pure: does not read .env files or cache anything (see getConfig).
 */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const issues: string[] = [];

  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    issues.push(...parsed.error.issues.map(describeZodIssue));
  }

  // The derived values below parse the optional variables, which are strings or
  // undefined whether or not the required ones passed, so they are checked even
  // when the schema failed.
  const raw = source as Partial<Record<keyof Env, string>>;

  function derive<T>(fn: () => T, fallback: T): T {
    try {
      return fn();
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
      return fallback;
    }
  }

  const port = derive(() => {
    const value = raw.PORT ? Number(raw.PORT) : DEFAULT_PORT;
    if (Number.isNaN(value)) {
      throw new Error("PORT must be a number");
    }
    return value;
  }, DEFAULT_PORT);

  const corsOrigins = derive(() => parseCorsOrigins(raw.CORS_ORIGINS, { credentials: CORS_CREDENTIALS }), []);

  const rateLimits = {
    portalAuthPerMinute: derive(
      () => parsePositiveInt(raw.RATE_LIMIT_PORTAL_AUTH_PER_MIN, "RATE_LIMIT_PORTAL_AUTH_PER_MIN", 10),
      10,
    ),
    agentAuthPerMinute: derive(
      () => parsePositiveInt(raw.RATE_LIMIT_AGENT_AUTH_PER_MIN, "RATE_LIMIT_AGENT_AUTH_PER_MIN", 30),
      30,
    ),
  };

  const shutdownTimeoutMs = derive(
    () => parsePositiveInt(raw.SHUTDOWN_TIMEOUT_MS, "SHUTDOWN_TIMEOUT_MS", DEFAULT_SHUTDOWN_TIMEOUT_MS),
    DEFAULT_SHUTDOWN_TIMEOUT_MS,
  );

  const shutdownDrainDelayMs = derive(() => {
    const value = raw.SHUTDOWN_DRAIN_DELAY_MS?.trim();
    if (!value) {
      return 0;
    }
    // Unlike the limits above, 0 is valid here: it means "close immediately".
    if (!/^\d+$/.test(value)) {
      throw new Error("SHUTDOWN_DRAIN_DELAY_MS must be a non-negative integer.");
    }
    return Number(value);
  }, 0);

  if (!parsed.success || issues.length > 0) {
    throw new ConfigError(issues);
  }

  return Object.freeze({
    env: Object.freeze(parsed.data),
    port,
    corsOrigins: Object.freeze(corsOrigins),
    corsCredentials: CORS_CREDENTIALS,
    trustProxy: parseTrustProxy(raw.TRUST_PROXY),
    cookieSecure: raw.COOKIE_SECURE?.trim().toLowerCase() === "true",
    rootAdminAllowedIps: Object.freeze(parseAllowedIps(raw.ROOT_ADMIN_ALLOWED_IPS)),
    rateLimits: Object.freeze(rateLimits),
    shutdownTimeoutMs,
    shutdownDrainDelayMs,
  });
}

let cached: Config | undefined;

/**
 * The process-wide config: loads gateway/.env into process.env (without overriding
 * variables that are already set), validates once, and returns the same object
 * on every later call. Throws ConfigError when the environment is invalid.
 */
export function getConfig(): Config {
  if (!cached) {
    loadDotenv();
    cached = loadConfig(process.env);
  }
  return cached;
}
