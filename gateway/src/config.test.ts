import { randomBytes } from "crypto";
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

  describe("credential vault KEK", () => {
    const kek = () => randomBytes(32).toString("base64");

    it("refuses to start in production without VAULT_KEK_V1", () => {
      const error = configError({ ...VALID_ENV, NODE_ENV: "production" });

      expect(error.issues).toEqual([
        "VAULT_KEK_V1 is required in production: the credential vault encrypts stored credentials with it (generate one with: openssl rand -base64 32).",
      ]);
      expect(configError({ ...VALID_ENV, NODE_ENV: "production", VAULT_KEK_V1: "" }).issues).toHaveLength(1);
    });

    it("starts without a KEK outside production, with the vault unconfigured", () => {
      const config = loadConfig(VALID_ENV);

      expect(config.vault.configured).toBe(false);
      expect(config.vault.currentVersion).toBe(1);
    });

    it("loads every VAULT_KEK_V<n> and the current version", () => {
      const v1 = kek();
      const v2 = kek();
      const config = loadConfig({
        ...VALID_ENV,
        NODE_ENV: "production",
        VAULT_KEK_V1: v1,
        VAULT_KEK_V2: ` ${v2} `,
        VAULT_KEK_CURRENT_VERSION: "2",
      });

      expect(config.vault.configured).toBe(true);
      expect(config.vault.currentVersion).toBe(2);
      expect(config.vault.versions).toEqual([1, 2]);
      expect(config.vault.key(1)?.toString("base64")).toBe(v1);
      expect(config.vault.key(2)?.toString("base64")).toBe(v2);
    });

    it("rejects a KEK that is not 32 bytes of canonical base64, without echoing it", () => {
      const tooShort = randomBytes(16).toString("base64");
      const base64url = randomBytes(32).toString("base64url");
      const error = configError({ ...VALID_ENV, VAULT_KEK_V1: tooShort, VAULT_KEK_V3: base64url });

      expect(error.issues).toEqual([
        "VAULT_KEK_V1 must be 32 bytes, base64-encoded (generate one with: openssl rand -base64 32).",
        "VAULT_KEK_V3 must be 32 bytes, base64-encoded (generate one with: openssl rand -base64 32).",
      ]);
      expect(error.message).not.toContain(tooShort);
      expect(error.message).not.toContain(base64url);
    });

    it("rejects a current version that is invalid or has no key", () => {
      expect(configError({ ...VALID_ENV, VAULT_KEK_V1: kek(), VAULT_KEK_CURRENT_VERSION: "0" }).issues).toEqual([
        "VAULT_KEK_CURRENT_VERSION must be a positive integer.",
      ]);
      expect(configError({ ...VALID_ENV, VAULT_KEK_V1: kek(), VAULT_KEK_CURRENT_VERSION: "2" }).issues).toEqual([
        "VAULT_KEK_CURRENT_VERSION is 2, but VAULT_KEK_V2 is not set.",
      ]);
    });

    it("keeps the keys out of the serialized config", () => {
      const v1 = kek();
      const config = loadConfig({ ...VALID_ENV, VAULT_KEK_V1: v1 });

      expect(JSON.stringify(config)).not.toContain(v1);
      expect(JSON.stringify(config)).toContain('"vault":{"currentVersion":1,"versions":[1]}');
      expect(config.env).not.toHaveProperty("VAULT_KEK_V1");
    });
  });
});
