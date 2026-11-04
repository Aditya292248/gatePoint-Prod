import { config } from "dotenv";
import { z } from "zod";
import { parseCorsOrigins, parsePositiveInt, parseTrustProxy } from "./utils/httpConfig";
import { parseAllowedIps } from "./utils/rootScope";

config();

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
});

export const env = envSchema.parse(process.env);

export const port = env.PORT ? Number(env.PORT) : 3000;

if (Number.isNaN(port)) {
  throw new Error("PORT must be a number");
}

// The web-ui sends credentials, so CORS is always configured with credentials: true.
export const CORS_CREDENTIALS = true;

export const corsOrigins = parseCorsOrigins(env.CORS_ORIGINS, { credentials: CORS_CREDENTIALS });

export const trustProxy = parseTrustProxy(env.TRUST_PROXY);

// Force the Secure attribute on portal cookies even when the request looks like plain
// HTTP (e.g. TLS terminated by a proxy that TRUST_PROXY does not cover). HTTPS requests
// always get Secure. Default false so local http dev works.
export const cookieSecure = env.COOKIE_SECURE?.trim().toLowerCase() === "true";

// Client IPs (as Express reports req.ip, so TRUST_PROXY applies) allowed to use ROOT_ADMIN_TOKEN.
// Empty means no restriction.
export const rootAdminAllowedIps = parseAllowedIps(env.ROOT_ADMIN_ALLOWED_IPS);

export const rateLimits = {
  portalAuthPerMinute: parsePositiveInt(env.RATE_LIMIT_PORTAL_AUTH_PER_MIN, "RATE_LIMIT_PORTAL_AUTH_PER_MIN", 10),
  agentAuthPerMinute: parsePositiveInt(env.RATE_LIMIT_AGENT_AUTH_PER_MIN, "RATE_LIMIT_AGENT_AUTH_PER_MIN", 30),
};
