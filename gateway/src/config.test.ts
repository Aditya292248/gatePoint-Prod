import { describe, expect, it } from "vitest";

import { ConfigError, loadConfig } from "./config";

const VALID_ENV = {
  DATABASE_URL: "postgresql://test:test@localhost:5432/test",
  JWT_SECRET: "test-jwt-secret",
  ROOT_ADMIN_TOKEN: "test-root-admin-token",
  OPENAI_API_KEY: "test-openai-key",
};

function configError(source: NodeJS.ProcessEnv): ConfigError {
  try {
    loadConfig(source);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected loadConfig to throw ConfigError");
}

describe("loadConfig", () => {
  it("lists every missing required variable, not just the first", () => {
    const error = configError({});

    expect(error.issues).toEqual([
      "DATABASE_URL is required but not set",
      "JWT_SECRET is required but not set",
      "ROOT_ADMIN_TOKEN is required but not set",
      "OPENAI_API_KEY is required but not set",
    ]);
    expect(error.message.split("\n")).toEqual([
      "Invalid gateway configuration (4 problems):",
      "  - DATABASE_URL is required but not set",
      "  - JWT_SECRET is required but not set",
      "  - ROOT_ADMIN_TOKEN is required but not set",
      "  - OPENAI_API_KEY is required but not set",
      "Set these in gateway/.env (see gateway/.env.example) or in the environment.",
    ]);
  });

  it("reports missing and invalid variables together", () => {
    const error = configError({
      DATABASE_URL: VALID_ENV.DATABASE_URL,
      JWT_SECRET: "",
      ROOT_ADMIN_TOKEN: VALID_ENV.ROOT_ADMIN_TOKEN,
      PORT: "not-a-port",
      WEBHOOK_URL: "not a url",
      CORS_ORIGINS: "*",
      RATE_LIMIT_AGENT_AUTH_PER_MIN: "0",
      SHUTDOWN_TIMEOUT_MS: "soon",
      SHUTDOWN_DRAIN_DELAY_MS: "-1",
    });

    expect(error.issues).toEqual([
      "JWT_SECRET is required",
      "OPENAI_API_KEY is required but not set",
      "WEBHOOK_URL: Invalid url",
      "PORT must be a number",
      "CORS_ORIGINS must not contain '*' because credentials are enabled; list explicit origins instead.",
      "RATE_LIMIT_AGENT_AUTH_PER_MIN must be a positive integer.",
      "SHUTDOWN_TIMEOUT_MS must be a positive integer.",
      "SHUTDOWN_DRAIN_DELAY_MS must be a non-negative integer.",
    ]);
  });

  it("builds a frozen config with the existing defaults", () => {
    const config = loadConfig(VALID_ENV);

    expect(config).toMatchObject({
      port: 3000,
      corsOrigins: ["http://localhost:5173"],
      corsCredentials: true,
      trustProxy: false,
      cookieSecure: false,
      rootAdminAllowedIps: [],
      rateLimits: { portalAuthPerMinute: 10, agentAuthPerMinute: 30 },
      shutdownTimeoutMs: 10_000,
      shutdownDrainDelayMs: 0,
    });
    expect(config.env.DATABASE_URL).toBe(VALID_ENV.DATABASE_URL);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.env)).toBe(true);
    expect(Object.isFrozen(config.rateLimits)).toBe(true);
  });

  it("parses the optional variables", () => {
    const config = loadConfig({
      ...VALID_ENV,
      PORT: "8080",
      TRUST_PROXY: "1",
      COOKIE_SECURE: "TRUE",
      ROOT_ADMIN_ALLOWED_IPS: "10.0.0.1, ::FFFF:10.0.0.2",
      SHUTDOWN_TIMEOUT_MS: "2500",
      SHUTDOWN_DRAIN_DELAY_MS: "5000",
    });

    expect(config).toMatchObject({
      port: 8080,
      trustProxy: 1,
      cookieSecure: true,
      rootAdminAllowedIps: ["10.0.0.1", "10.0.0.2"],
      shutdownTimeoutMs: 2500,
      shutdownDrainDelayMs: 5000,
    });
    expect(loadConfig({ ...VALID_ENV, SHUTDOWN_DRAIN_DELAY_MS: "0" }).shutdownDrainDelayMs).toBe(0);
  });
});
