import { GITHUB_API_BASE_URL, SLACK_API_URL as PACKAGE_SLACK_API_URL } from "@gatepoint/connectors";
import { randomBytes } from "crypto";
import { describe, expect, it } from "vitest";

import {
  ConfigError,
  DROPBOX_ENDPOINT_DEFAULTS,
  callbackHostWarning,
  loadConfig,
  providerCallbackUrls,
} from "./config";

const VALID_ENV = {
  DATABASE_URL: "postgresql://test:test@localhost:5432/test",
  ROOT_ADMIN_TOKEN: "test-root-admin-token",
};

// Production also requires PUBLIC_BASE_URL.
const PRODUCTION = { NODE_ENV: "production", PUBLIC_BASE_URL: "https://gatepoint.example.com" };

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

    expect(error.issues).toEqual(["DATABASE_URL is required but not set", "ROOT_ADMIN_TOKEN is required but not set"]);
    expect(error.message.split("\n")).toEqual([
      "Invalid gateway configuration (2 problems):",
      "  - DATABASE_URL is required but not set",
      "  - ROOT_ADMIN_TOKEN is required but not set",
      "Set these in gateway/.env (see gateway/.env.example) or in the environment.",
    ]);
  });

  it("reports missing and invalid variables together", () => {
    const error = configError({
      DATABASE_URL: VALID_ENV.DATABASE_URL,
      ROOT_ADMIN_TOKEN: VALID_ENV.ROOT_ADMIN_TOKEN,
      PORT: "not-a-port",
      WEBHOOK_URL: "not a url",
      CORS_ORIGINS: "*",
      RATE_LIMIT_PORTAL_AUTH_PER_MIN: "0",
      SHUTDOWN_TIMEOUT_MS: "soon",
      SHUTDOWN_DRAIN_DELAY_MS: "-1",
    });

    expect(error.issues).toEqual([
      "WEBHOOK_URL: Invalid url",
      "PORT must be a number",
      "CORS_ORIGINS must not contain '*' because credentials are enabled; list explicit origins instead.",
      "RATE_LIMIT_PORTAL_AUTH_PER_MIN must be a positive integer.",
      "SHUTDOWN_TIMEOUT_MS must be a positive integer.",
      "SHUTDOWN_DRAIN_DELAY_MS must be a non-negative integer.",
    ]);
  });

  it.each(["JWT_SECRET", "OPENAI_API_KEY"])("starts without %s, and ignores one that is still set", (name) => {
    expect(() => loadConfig(VALID_ENV)).not.toThrow();
    expect(loadConfig({ ...VALID_ENV, [name]: "left-over" }).env).not.toHaveProperty(name);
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
      rateLimits: { portalAuthPerMinute: 10, oauthPerMinute: 60 },
      oauth: { publicBaseUrl: "http://localhost:3000", cimdDevAllowHosts: [] },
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
      const error = configError({ ...VALID_ENV, ...PRODUCTION });

      expect(error.issues).toEqual([
        "VAULT_KEK_V1 is required in production: the credential vault encrypts stored credentials with it. Mount a volume at /data (or set GATEPOINT_DATA_DIR to a directory) and the gateway generates one into secrets.json there on first start, or set it yourself. (Generate one with: openssl rand -base64 32.)",
      ]);
      expect(configError({ ...VALID_ENV, ...PRODUCTION, VAULT_KEK_V1: "" }).issues).toHaveLength(1);
      // An operator's own keyring: the gateway generates nothing for it, so no /data hint.
      expect(
        configError({ ...VALID_ENV, ...PRODUCTION, VAULT_KEK_CURRENT_VERSION: "2", VAULT_KEK_V1: kek() }).issues,
      ).toEqual([
        "VAULT_KEK_V2 is required in production: the credential vault encrypts stored credentials with it. (Generate one with: openssl rand -base64 32.)",
      ]);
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
        ...PRODUCTION,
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

  describe("Google OAuth", () => {
    const google = {
      GOOGLE_CLIENT_ID: "client.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "client-secret-value",
    };

    it("is unconfigured (null) when the client id and secret are unset or empty", () => {
      expect(loadConfig(VALID_ENV).google).toBeNull();
      expect(loadConfig({ ...VALID_ENV, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: " " }).google).toBeNull();
    });

    it("uses Google's endpoints and the local callback by default", () => {
      expect(loadConfig({ ...VALID_ENV, ...google }).google).toMatchObject({
        clientId: google.GOOGLE_CLIENT_ID,
        clientSecret: google.GOOGLE_CLIENT_SECRET,
        redirectUri: "http://localhost:3000/v1/connections/google/callback",
        authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        revokeUrl: "https://oauth2.googleapis.com/revoke",
        jwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
        signInRedirectUri: "http://localhost:3000/v1/portal/google/callback",
      });
    });

    it("follows PUBLIC_BASE_URL for both callbacks when no override is set, never localhost", () => {
      // The tunnel case: the old default sent Google a localhost callback even behind a public host.
      const config = loadConfig({ ...VALID_ENV, ...google, PUBLIC_BASE_URL: "https://x.example" });
      expect(config.google?.redirectUri).toBe("https://x.example/v1/connections/google/callback");
      expect(config.google?.signInRedirectUri).toBe("https://x.example/v1/portal/google/callback");
      // Empty overrides (docker-compose passes them through unset) count as unset.
      const empty = loadConfig({
        ...VALID_ENV,
        ...google,
        PUBLIC_BASE_URL: "https://x.example",
        GOOGLE_REDIRECT_URI: "",
        GOOGLE_SIGNIN_REDIRECT_URI: " ",
      });
      expect(empty.google?.redirectUri).toBe("https://x.example/v1/connections/google/callback");
      expect(empty.google?.signInRedirectUri).toBe("https://x.example/v1/portal/google/callback");
    });

    it("lets explicit overrides win over PUBLIC_BASE_URL, for every provider", () => {
      const config = loadConfig({
        ...VALID_ENV,
        ...google,
        PUBLIC_BASE_URL: "https://x.example",
        GOOGLE_REDIRECT_URI: "https://override.example/g/connect",
        GOOGLE_SIGNIN_REDIRECT_URI: "https://override.example/g/signin",
        GITHUB_APP_ID: "123",
        GITHUB_APP_CLIENT_ID: "Iv1.abc",
        GITHUB_APP_CLIENT_SECRET: "gh-secret",
        GITHUB_APP_SLUG: "gp",
        GITHUB_REDIRECT_URI: "https://override.example/gh",
        SLACK_CLIENT_ID: "1.2",
        SLACK_CLIENT_SECRET: "slack-secret",
        SLACK_SIGNING_SECRET: "slack-signing",
        SLACK_REDIRECT_URI: "https://override.example/slack",
      });
      expect(config.google?.redirectUri).toBe("https://override.example/g/connect");
      expect(config.google?.signInRedirectUri).toBe("https://override.example/g/signin");
      expect(config.github?.redirectUri).toBe("https://override.example/gh");
      expect(config.slack?.redirectUri).toBe("https://override.example/slack");
    });

    it("works out each callback once, for the flows and Gateway setup alike (providerCallbackUrls)", () => {
      const source = { PUBLIC_BASE_URL: "https://x.example" };
      expect(providerCallbackUrls("google", source, "https://x.example")).toEqual({
        "/v1/connections/google/callback": "https://x.example/v1/connections/google/callback",
        "/v1/portal/google/callback": "https://x.example/v1/portal/google/callback",
      });
      // A connector-kit provider's paths, which have no override variable, follow PUBLIC_BASE_URL.
      expect(
        providerCallbackUrls("dropbox", source, "https://x.example", ["/v1/connections/dropbox/callback"]),
      ).toEqual({
        "/v1/connections/dropbox/callback": "https://x.example/v1/connections/dropbox/callback",
      });
      // The sign-in callback stays on the connect callback's host when only that one is overridden.
      expect(
        providerCallbackUrls(
          "google",
          { GOOGLE_REDIRECT_URI: "http://localhost:3000/v1/connections/google/callback" },
          "https://x.example",
        ),
      ).toMatchObject({ "/v1/portal/google/callback": "http://localhost:3000/v1/portal/google/callback" });
    });

    it("puts the sign-in callback on the Connect Gmail callback's host, not PUBLIC_BASE_URL", () => {
      // MCP clients reach the gateway through a tunnel, but the browser's session cookie lives on
      // localhost, where the Connect Gmail callback already points.
      const split = {
        ...VALID_ENV,
        ...google,
        PUBLIC_BASE_URL: "https://tunnel.example.com",
        GOOGLE_REDIRECT_URI: "http://localhost:3000/v1/connections/google/callback",
      };
      expect(loadConfig(split).google?.signInRedirectUri).toBe("http://localhost:3000/v1/portal/google/callback");

      const sameOrigin = { ...split, GOOGLE_REDIRECT_URI: "https://gp.example.com/v1/connections/google/callback" };
      expect(loadConfig(sameOrigin).google?.signInRedirectUri).toBe("https://gp.example.com/v1/portal/google/callback");
    });

    it("warns at boot when callbacks go to a public host while the web UI is on localhost, and not otherwise", () => {
      const warning = callbackHostWarning({}, "https://tunnel.example.com", "http://localhost:5173");
      expect(warning).toContain("tunnel.example.com");
      expect(warning).toContain("GOOGLE_REDIRECT_URI");
      expect(warning).not.toContain("GOOGLE_SIGNIN_REDIRECT_URI");
      // Negative cases: one host (ports do not matter to cookies); a web UI and an API on their own
      // public domains; every connect callback overridden (Google's sign-in one follows its connect one).
      expect(callbackHostWarning({}, "http://localhost:3000", "http://localhost:5173")).toBeNull();
      expect(callbackHostWarning({}, "https://api.example.com", "https://app.example.com")).toBeNull();
      const overridden = {
        GOOGLE_REDIRECT_URI: "http://localhost:3000/v1/connections/google/callback",
        GITHUB_REDIRECT_URI: "http://localhost:3000/v1/connections/github/callback",
        SLACK_REDIRECT_URI: "http://localhost:3000/v1/dashboard/slack/callback",
      };
      expect(callbackHostWarning(overridden, "https://tunnel.example.com", "http://localhost:5173")).toBeNull();
    });

    it("enables the fake Google sign-in only with GOOGLE_SIGNIN_FAKE=true", () => {
      expect(loadConfig(VALID_ENV).googleSignInFake).toBe(false);
      expect(loadConfig({ ...VALID_ENV, CONNECTOR_MODE: "fake" }).googleSignInFake).toBe(false);
      expect(loadConfig({ ...VALID_ENV, GOOGLE_SIGNIN_FAKE: "false" }).googleSignInFake).toBe(false);
      expect(loadConfig({ ...VALID_ENV, GOOGLE_SIGNIN_FAKE: " TRUE " }).googleSignInFake).toBe(true);
      expect(configError({ ...VALID_ENV, GOOGLE_SIGNIN_FAKE: "yes" }).issues).toEqual([
        "GOOGLE_SIGNIN_FAKE must be true or false.",
      ]);
    });

    it("uses GOOGLE_SIGNIN_REDIRECT_URI when set, and rejects an invalid one", () => {
      const env = { ...VALID_ENV, ...google };
      expect(
        loadConfig({ ...env, GOOGLE_SIGNIN_REDIRECT_URI: "https://app.example.com/v1/portal/google/callback" }).google
          ?.signInRedirectUri,
      ).toBe("https://app.example.com/v1/portal/google/callback");
      expect(configError({ ...env, GOOGLE_SIGNIN_REDIRECT_URI: "nope" }).issues).toEqual([
        "GOOGLE_SIGNIN_REDIRECT_URI must be an absolute URL.",
      ]);
    });

    it("rejects a client id without a secret", () => {
      expect(configError({ ...VALID_ENV, GOOGLE_CLIENT_ID: "client" }).issues).toEqual([
        "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together (or both left unset).",
      ]);
    });

    it("rejects half a client for the providers read from their variables, and accepts both or neither", () => {
      expect(configError({ ...VALID_ENV, LINEAR_CLIENT_ID: "client" }).issues).toEqual([
        "LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET must be set together (or both left unset).",
      ]);
      expect(configError({ ...VALID_ENV, DROPBOX_APP_SECRET: "secret" }).issues).toEqual([
        "DROPBOX_APP_KEY and DROPBOX_APP_SECRET must be set together (or both left unset).",
      ]);
      expect(() => loadConfig({ ...VALID_ENV, MICROSOFT_CLIENT_ID: "id", MICROSOFT_CLIENT_SECRET: "s" })).not.toThrow();
      expect(() => loadConfig({ ...VALID_ENV, HUBSPOT_CLIENT_ID: "  ", HUBSPOT_CLIENT_SECRET: "" })).not.toThrow();
    });

    it("accepts endpoint overrides, but only https ones in production", () => {
      const overrides = { GOOGLE_TOKEN_URL: "http://127.0.0.1:9999/token", GOOGLE_AUTH_URL: "not a url" };
      expect(configError({ ...VALID_ENV, ...google, ...overrides }).issues).toEqual([
        "GOOGLE_AUTH_URL must be an absolute URL.",
      ]);
      expect(
        configError({
          ...VALID_ENV,
          ...google,
          ...PRODUCTION,
          VAULT_KEK_V1: randomBytes(32).toString("base64"),
          ...overrides,
        }).issues,
      ).toEqual(["GOOGLE_AUTH_URL must be an absolute URL.", "GOOGLE_TOKEN_URL must use https in production."]);
      expect(
        loadConfig({ ...VALID_ENV, ...google, GOOGLE_TOKEN_URL: overrides.GOOGLE_TOKEN_URL }).google?.tokenUrl,
      ).toBe(overrides.GOOGLE_TOKEN_URL);
    });

    it("keeps the client secret out of the serialized config", () => {
      const config = loadConfig({ ...VALID_ENV, ...google });
      expect(JSON.stringify(config)).not.toContain(google.GOOGLE_CLIENT_SECRET);
      expect(JSON.stringify(config)).toContain(google.GOOGLE_CLIENT_ID);
      expect(config.env).not.toHaveProperty("GOOGLE_CLIENT_SECRET");
    });

    it("sends the browser back to WEB_APP_URL, or else the first CORS origin", () => {
      expect(loadConfig(VALID_ENV).webAppUrl).toBe("http://localhost:5173");
      expect(
        loadConfig({ ...VALID_ENV, CORS_ORIGINS: "https://app.example.com,https://b.example.com" }).webAppUrl,
      ).toBe("https://app.example.com");
      expect(loadConfig({ ...VALID_ENV, WEB_APP_URL: "https://app.example.com/" }).webAppUrl).toBe(
        "https://app.example.com",
      );
    });
  });

  describe("Slack", () => {
    const slack = {
      SLACK_CLIENT_ID: "1234.5678",
      SLACK_CLIENT_SECRET: "slack-client-secret-value",
      SLACK_SIGNING_SECRET: "slack-signing-secret-value",
    };

    it("is not configured in real mode without SLACK_* variables", () => {
      expect(loadConfig(VALID_ENV).slack).toBeNull();
      expect(loadConfig({ ...VALID_ENV, SLACK_CLIENT_ID: " ", SLACK_SIGNING_SECRET: "" }).slack).toBeNull();
    });

    it("reads the app credentials, with slack.com endpoints and a callback on PUBLIC_BASE_URL", () => {
      expect(loadConfig({ ...VALID_ENV, ...slack, PUBLIC_BASE_URL: "https://gp.example.com" }).slack).toMatchObject({
        mode: "real",
        clientId: slack.SLACK_CLIENT_ID,
        clientSecret: slack.SLACK_CLIENT_SECRET,
        signingSecret: slack.SLACK_SIGNING_SECRET,
        redirectUri: "https://gp.example.com/v1/dashboard/slack/callback",
        authorizeUrl: "https://slack.com/oauth/v2/authorize",
        apiUrl: "https://slack.com/api",
      });
    });

    it("takes SLACK_API_URL from the environment, else the package's SLACK_API_URL", () => {
      const env = { ...VALID_ENV, ...slack, PUBLIC_BASE_URL: "https://gp.example.com" };
      expect(loadConfig(env).slack?.apiUrl).toBe(PACKAGE_SLACK_API_URL);
      expect(loadConfig({ ...env, SLACK_API_URL: "https://slack.example.com/api" }).slack?.apiUrl).toBe(
        "https://slack.example.com/api",
      );
    });

    it("requires the client id, client secret and signing secret together", () => {
      const { SLACK_SIGNING_SECRET: _omitted, ...partial } = slack;
      expect(configError({ ...VALID_ENV, ...partial }).issues).toEqual([
        "SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and SLACK_SIGNING_SECRET must be set together (or all left unset).",
      ]);
    });

    it("is always available in fake mode, without a signing secret unless one is given", () => {
      const config = loadConfig({ ...VALID_ENV, CONNECTOR_MODE: "fake" }).slack;
      expect(config).toMatchObject({ mode: "fake", signingSecret: null });
      expect(loadConfig({ ...VALID_ENV, CONNECTOR_MODE: "fake", ...slack }).slack?.signingSecret).toBe(
        slack.SLACK_SIGNING_SECRET,
      );
    });

    it("refuses http endpoint overrides in production", () => {
      expect(
        configError({
          ...VALID_ENV,
          ...slack,
          ...PRODUCTION,
          VAULT_KEK_V1: randomBytes(32).toString("base64"),
          SLACK_API_URL: "http://127.0.0.1:9999/api",
        }).issues,
      ).toEqual(["SLACK_API_URL must use https in production."]);
    });

    it("keeps the secrets out of the serialized config", () => {
      const config = loadConfig({ ...VALID_ENV, ...slack });
      const serialized = JSON.stringify(config);
      expect(serialized).not.toContain(slack.SLACK_CLIENT_SECRET);
      expect(serialized).not.toContain(slack.SLACK_SIGNING_SECRET);
      expect(serialized).toContain(slack.SLACK_CLIENT_ID);
      expect(config.env).not.toHaveProperty("SLACK_CLIENT_SECRET");
    });
  });

  describe("connect providers' settings", () => {
    it("defaults to no redirect overrides, the common Microsoft tenant and Dropbox's endpoints", () => {
      expect(loadConfig(VALID_ENV).connectProviders).toEqual({
        redirectUris: {},
        microsoftTenant: "common",
        dropbox: DROPBOX_ENDPOINT_DEFAULTS,
      });
    });

    it("reads <PROVIDER>_REDIRECT_URI as given, MICROSOFT_TENANT and the DROPBOX_* stand-in URLs", () => {
      const config = loadConfig({
        ...VALID_ENV,
        HUBSPOT_REDIRECT_URI: " http://localhost:3000/cb ",
        NOTION_REDIRECT_URI: "https://gp.example.com/v1/connections/notion/callback",
        MICROSOFT_TENANT: "organizations",
        DROPBOX_API_URL: "http://127.0.0.1:9999/",
      }).connectProviders;
      expect(config.redirectUris).toEqual({
        hubspot: "http://localhost:3000/cb",
        notion: "https://gp.example.com/v1/connections/notion/callback",
      });
      expect(config.microsoftTenant).toBe("organizations");
      expect(config.dropbox.apiUrl).toBe("http://127.0.0.1:9999");
    });

    it("refuses a redirect URI that is not an absolute URL, and plain-http Dropbox URLs in production", () => {
      expect(configError({ ...VALID_ENV, LINEAR_REDIRECT_URI: "/v1/connections/linear/callback" }).issues).toEqual([
        "LINEAR_REDIRECT_URI must be an absolute URL.",
      ]);
      expect(
        configError({ ...VALID_ENV, ...PRODUCTION, DROPBOX_TOKEN_URL: "http://127.0.0.1:9999/token" }).issues,
      ).toContain("DROPBOX_TOKEN_URL must use https in production.");
    });
  });

  describe("GitHub App", () => {
    const githubApp = {
      GITHUB_APP_ID: "123456",
      GITHUB_APP_CLIENT_ID: "Iv23liExampleClient",
      GITHUB_APP_CLIENT_SECRET: "github-client-secret-value",
      GITHUB_APP_SLUG: "gatepoint-example",
    };

    it("is not configured in real mode without GITHUB_APP_* variables", () => {
      expect(loadConfig(VALID_ENV).github).toBeNull();
      expect(loadConfig({ ...VALID_ENV, GITHUB_APP_ID: " ", GITHUB_APP_SLUG: "" }).github).toBeNull();
    });

    it("reads the app, with github.com endpoints and a callback on PUBLIC_BASE_URL", () => {
      expect(
        loadConfig({ ...VALID_ENV, ...githubApp, PUBLIC_BASE_URL: "https://gp.example.com" }).github,
      ).toMatchObject({
        mode: "real",
        appId: "123456",
        clientId: githubApp.GITHUB_APP_CLIENT_ID,
        clientSecret: githubApp.GITHUB_APP_CLIENT_SECRET,
        slug: "gatepoint-example",
        redirectUri: "https://gp.example.com/v1/connections/github/callback",
        webUrl: "https://github.com",
        apiUrl: "https://api.github.com",
      });
    });

    it("takes GITHUB_API_URL from the environment, else the package's GITHUB_API_BASE_URL", () => {
      const env = { ...VALID_ENV, ...githubApp, PUBLIC_BASE_URL: "https://gp.example.com" };
      expect(loadConfig(env).github?.apiUrl).toBe(GITHUB_API_BASE_URL);
      expect(loadConfig({ ...env, GITHUB_API_URL: "https://ghe.example.com/api/v3" }).github?.apiUrl).toBe(
        "https://ghe.example.com/api/v3",
      );
    });

    it("requires all four GITHUB_APP_* variables together", () => {
      const { GITHUB_APP_SLUG: _omitted, ...partial } = githubApp;
      expect(configError({ ...VALID_ENV, ...partial }).issues).toEqual([
        "GITHUB_APP_ID, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET and GITHUB_APP_SLUG must be set together (or all left unset).",
      ]);
    });

    it("refuses a non-numeric App ID and a slug that is not a URL name", () => {
      expect(
        configError({ ...VALID_ENV, ...githubApp, GITHUB_APP_ID: "Iv23li", GITHUB_APP_SLUG: "my app/x" }).issues,
      ).toEqual([
        "GITHUB_APP_ID must be the app's numeric App ID.",
        "GITHUB_APP_SLUG must be the app's URL name (letters, digits and dashes).",
      ]);
    });

    it("is always available in fake mode", () => {
      expect(loadConfig({ ...VALID_ENV, CONNECTOR_MODE: "fake" }).github).toMatchObject({ mode: "fake" });
    });

    it("refuses http endpoint overrides in production", () => {
      expect(
        configError({
          ...VALID_ENV,
          ...githubApp,
          ...PRODUCTION,
          VAULT_KEK_V1: randomBytes(32).toString("base64"),
          GITHUB_API_URL: "http://127.0.0.1:9999",
        }).issues,
      ).toEqual(["GITHUB_API_URL must use https in production."]);
    });

    it("keeps the client secret out of the serialized config", () => {
      const config = loadConfig({ ...VALID_ENV, ...githubApp });
      const serialized = JSON.stringify(config);
      expect(serialized).not.toContain(githubApp.GITHUB_APP_CLIENT_SECRET);
      expect(serialized).toContain(githubApp.GITHUB_APP_CLIENT_ID);
      expect(config.env).not.toHaveProperty("GITHUB_APP_CLIENT_SECRET");
    });
  });

  describe("the CA signing key for decision-log checkpoints", () => {
    const seed = Buffer.alloc(32, 7).toString("base64");

    it("is null when GW_CA_ED25519_PRIVATE_B64 is unset or empty", () => {
      expect(loadConfig(VALID_ENV).caSigningKey).toBeNull();
      expect(loadConfig({ ...VALID_ENV, GW_CA_ED25519_PRIVATE_B64: " " }).caSigningKey).toBeNull();
    });

    it("derives the public key and a key id from the private key, and keeps the seed out of the config", () => {
      const key = loadConfig({ ...VALID_ENV, GW_CA_ED25519_PRIVATE_B64: seed }).caSigningKey;
      expect(key?.publicKey).toHaveLength(32);
      expect(key?.keyId).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(loadConfig({ ...VALID_ENV, GW_CA_ED25519_PRIVATE_B64: seed }))).not.toContain(seed);
    });

    it("rejects a bad length, a public key that does not match, and a public key alone, without echoing the key", () => {
      const otherPublic = Buffer.alloc(32, 9).toString("base64");
      for (const env of [
        { GW_CA_ED25519_PRIVATE_B64: Buffer.alloc(16).toString("base64") },
        { GW_CA_ED25519_PRIVATE_B64: "not base64!" },
        { GW_CA_ED25519_PRIVATE_B64: seed, GW_CA_ED25519_PUBLIC_B64: otherPublic },
        { GW_CA_ED25519_PUBLIC_B64: otherPublic },
      ]) {
        const { issues } = configError({ ...VALID_ENV, ...env });
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatch(/GW_CA_ED25519/);
        expect(issues[0]).not.toContain(seed);
      }
    });
  });

  describe("rate limits on MCP tool calls", () => {
    it("allows 30 calls a minute (burst 10) and 10 writes a minute (burst 3) by default", () => {
      expect(loadConfig(VALID_ENV).toolCallRateLimits).toEqual({
        read: { perMinute: 30, burst: 10 },
        write: { perMinute: 10, burst: 3 },
      });
    });

    it("reads the overrides, with 0 turning a bucket off and empty meaning the default", () => {
      const config = loadConfig({
        ...VALID_ENV,
        RATE_LIMIT_TOOL_CALLS_PER_MIN: " 120 ",
        RATE_LIMIT_TOOL_CALLS_BURST: "",
        RATE_LIMIT_WRITE_TOOL_CALLS_PER_MIN: "0",
        RATE_LIMIT_WRITE_TOOL_CALLS_BURST: "1",
      });
      expect(config.toolCallRateLimits).toEqual({
        read: { perMinute: 120, burst: 10 },
        write: { perMinute: 0, burst: 1 },
      });
    });

    it("rejects a burst of 0, negative, fractional and too large values", () => {
      expect(
        configError({
          ...VALID_ENV,
          RATE_LIMIT_TOOL_CALLS_PER_MIN: "-1",
          RATE_LIMIT_TOOL_CALLS_BURST: "0",
          RATE_LIMIT_WRITE_TOOL_CALLS_PER_MIN: "2.5",
          RATE_LIMIT_WRITE_TOOL_CALLS_BURST: "10001",
        }).issues,
      ).toEqual([
        "RATE_LIMIT_TOOL_CALLS_PER_MIN must be a whole number from 0 to 10000.",
        "RATE_LIMIT_TOOL_CALLS_BURST must be a whole number from 1 to 10000.",
        "RATE_LIMIT_WRITE_TOOL_CALLS_PER_MIN must be a whole number from 0 to 10000.",
        "RATE_LIMIT_WRITE_TOOL_CALLS_BURST must be a whole number from 1 to 10000.",
      ]);
    });
  });

  describe("sign-up allow-list", () => {
    it("is off (open sign-up) when unset or blank", () => {
      expect(loadConfig(VALID_ENV).signupAllowList).toBeNull();
      expect(loadConfig({ ...VALID_ENV, SIGNUP_ALLOWED_EMAILS: "" }).signupAllowList).toBeNull();
      expect(loadConfig({ ...VALID_ENV, SIGNUP_ALLOWED_EMAILS: "   " }).signupAllowList).toBeNull();
    });

    it("parses addresses and @domains, normalized", () => {
      const list = loadConfig({
        ...VALID_ENV,
        SIGNUP_ALLOWED_EMAILS: " Priya@ACME.com , @Example.ORG,",
      }).signupAllowList;
      expect(list && [...list.emails]).toEqual(["priya@acme.com"]);
      expect(list && [...list.domains]).toEqual(["example.org"]);
    });

    it("refuses to start with a malformed entry, naming each one", () => {
      expect(configError({ ...VALID_ENV, SIGNUP_ALLOWED_EMAILS: "priya@acme.com, acme.com, *@x.org" }).issues).toEqual([
        'SIGNUP_ALLOWED_EMAILS entry "acme.com" is neither an email address (priya@acme.com) nor a whole domain (@acme.com).',
        'SIGNUP_ALLOWED_EMAILS entry "*@x.org" is neither an email address (priya@acme.com) nor a whole domain (@acme.com).',
      ]);
    });

    it("refuses to start with only commas, rather than silently opening sign-up", () => {
      expect(configError({ ...VALID_ENV, SIGNUP_ALLOWED_EMAILS: " , ," }).issues).toEqual([
        "SIGNUP_ALLOWED_EMAILS has no entries; leave it empty to allow anyone to sign up, or list addresses or @domains.",
      ]);
    });
  });

  describe("approval sweeper", () => {
    it("sweeps every 30 s and takes a call EXECUTING for 10 minutes to be stuck, by default", () => {
      expect(loadConfig(VALID_ENV).approvalSweeper).toEqual({ intervalMs: 30_000, stuckAfterMs: 600_000 });
    });

    it("reads the overrides, with an interval of 0 turning the sweeper off", () => {
      const config = loadConfig({ ...VALID_ENV, APPROVAL_SWEEP_INTERVAL_MS: "0", TOOL_CALL_STUCK_AFTER_MS: "300000" });
      expect(config.approvalSweeper).toEqual({ intervalMs: 0, stuckAfterMs: 300_000 });
    });

    it("rejects a too-frequent interval and a stuck threshold close to a live call's duration", () => {
      expect(
        configError({ ...VALID_ENV, APPROVAL_SWEEP_INTERVAL_MS: "10", TOOL_CALL_STUCK_AFTER_MS: "60000" }).issues,
      ).toEqual([
        "APPROVAL_SWEEP_INTERVAL_MS must be 0 (off) or a whole number of milliseconds from 1000 to 3600000.",
        "TOOL_CALL_STUCK_AFTER_MS must be a whole number of milliseconds from 120000 to 86400000.",
      ]);
      expect(configError({ ...VALID_ENV, TOOL_CALL_STUCK_AFTER_MS: "ten minutes" }).issues).toEqual([
        "TOOL_CALL_STUCK_AFTER_MS must be a whole number of milliseconds from 120000 to 86400000.",
      ]);
    });
  });

  describe("connectors", () => {
    it("calls the real Gmail API by default, in production too", () => {
      expect(loadConfig(VALID_ENV).connectors).toEqual({ mode: "real", gmailApiUrl: "https://gmail.googleapis.com" });
      expect(
        loadConfig({ ...VALID_ENV, ...PRODUCTION, VAULT_KEK_V1: randomBytes(32).toString("base64") }).connectors.mode,
      ).toBe("real");
    });

    it("accepts CONNECTOR_MODE=fake and a GMAIL_API_URL override", () => {
      expect(
        loadConfig({ ...VALID_ENV, CONNECTOR_MODE: " Fake ", GMAIL_API_URL: "http://127.0.0.1:9999/" }).connectors,
      ).toEqual({ mode: "fake", gmailApiUrl: "http://127.0.0.1:9999" });
    });

    it("rejects an unknown mode and a plain-http Gmail URL in production", () => {
      expect(configError({ ...VALID_ENV, CONNECTOR_MODE: "mock" }).issues).toEqual([
        "CONNECTOR_MODE must be one of real, fake.",
      ]);
      expect(
        configError({
          ...VALID_ENV,
          ...PRODUCTION,
          VAULT_KEK_V1: randomBytes(32).toString("base64"),
          GMAIL_API_URL: "http://gmail.example.test",
        }).issues,
      ).toEqual(["GMAIL_API_URL must use https in production."]);
    });
  });

  describe("hosted demo", () => {
    it("is off by default and on with DEMO_MODE=true and the fake connector", () => {
      expect(loadConfig(VALID_ENV).demo).toEqual({ enabled: false });
      expect(loadConfig({ ...VALID_ENV, DEMO_MODE: "true", CONNECTOR_MODE: "fake" }).demo).toEqual({ enabled: true });
    });

    it("refuses DEMO_MODE with real connectors, with the shared fake Google sign-in, or a value other than true or false", () => {
      expect(configError({ ...VALID_ENV, DEMO_MODE: "true" }).issues).toEqual([
        "DEMO_MODE=true needs CONNECTOR_MODE=fake: demo workspaces get the simulated mailbox, never a real Gmail account.",
      ]);
      expect(
        configError({ ...VALID_ENV, DEMO_MODE: "true", CONNECTOR_MODE: "fake", GOOGLE_SIGNIN_FAKE: "true" }).issues,
      ).toEqual(["DEMO_MODE=true refuses GOOGLE_SIGNIN_FAKE=true: it signs every visitor in as one shared user."]);
      expect(configError({ ...VALID_ENV, DEMO_MODE: "yes" }).issues).toEqual(["DEMO_MODE must be true or false."]);
    });
  });

  describe("approvals", () => {
    it("holds 45 s, polls every 2 s and expires approvals after 15 min by default, without LISTEN", () => {
      expect(loadConfig(VALID_ENV).approvals).toEqual({
        holdMs: 45_000,
        pollMs: 2_000,
        expiryMs: 900_000,
        listenUrl: null,
      });
    });

    it("reads the overrides, and keeps the LISTEN URL (it has a password) out of env", () => {
      const listenUrl = "postgresql://gatepoint:listen-secret@db.example.test:5432/gatepoint";
      const config = loadConfig({
        ...VALID_ENV,
        APPROVAL_HOLD_MS: "0",
        APPROVAL_POLL_MS: "500",
        APPROVAL_EXPIRY_MS: "60000",
        DATABASE_LISTEN_URL: listenUrl,
      });
      expect(config.approvals).toEqual({ holdMs: 0, pollMs: 500, expiryMs: 60_000, listenUrl });
      expect(config.env).not.toHaveProperty("DATABASE_LISTEN_URL");
    });

    it("rejects a hold longer than MCP clients wait, bad numbers and a non-Postgres LISTEN URL", () => {
      expect(
        configError({
          ...VALID_ENV,
          APPROVAL_HOLD_MS: "60000",
          APPROVAL_POLL_MS: "fast",
          APPROVAL_EXPIRY_MS: "10",
          DATABASE_LISTEN_URL: "mysql://db",
        }).issues,
      ).toEqual([
        "APPROVAL_HOLD_MS must be a whole number of milliseconds from 0 to 55000.",
        "APPROVAL_POLL_MS must be a whole number of milliseconds from 50 to 60000.",
        "APPROVAL_EXPIRY_MS must be a whole number of milliseconds from 1000 to 604800000.",
        "DATABASE_LISTEN_URL must be a postgresql:// URL.",
      ]);
    });
  });

  describe("approval cap", () => {
    it("allows 10 pending approvals per agent and 50 per tenant by default, and treats blank as unset", () => {
      expect(loadConfig(VALID_ENV).approvalCap).toEqual({ perAgent: 10, perTenant: 50 });
      expect(
        loadConfig({ ...VALID_ENV, APPROVAL_CAP_PER_AGENT: " ", APPROVAL_CAP_PER_TENANT: "" }).approvalCap,
      ).toEqual({ perAgent: 10, perTenant: 50 });
    });

    it("reads the overrides", () => {
      const config = loadConfig({ ...VALID_ENV, APPROVAL_CAP_PER_AGENT: "3", APPROVAL_CAP_PER_TENANT: "200" });
      expect(config.approvalCap).toEqual({ perAgent: 3, perTenant: 200 });
    });

    it("rejects zero (it would deny every Ask call), fractions, words and huge values", () => {
      for (const [perAgent, perTenant] of [
        ["0", "-1.5"],
        ["2.5", "lots"],
        ["10001", "1e9"],
      ]) {
        expect(
          configError({ ...VALID_ENV, APPROVAL_CAP_PER_AGENT: perAgent, APPROVAL_CAP_PER_TENANT: perTenant }).issues,
        ).toEqual([
          "APPROVAL_CAP_PER_AGENT must be a whole number from 1 to 10000.",
          "APPROVAL_CAP_PER_TENANT must be a whole number from 1 to 10000.",
        ]);
      }
    });
  });

  describe("OAuth authorization server", () => {
    it("takes PUBLIC_BASE_URL as an origin, without a trailing slash", () => {
      const config = loadConfig({
        ...VALID_ENV,
        PUBLIC_BASE_URL: "https://Gatepoint.Example.com/",
        RATE_LIMIT_OAUTH_PER_MIN: "5",
      });
      expect(config.oauth.publicBaseUrl).toBe("https://gatepoint.example.com");
      expect(config.rateLimits.oauthPerMinute).toBe(5);
      expect(loadConfig({ ...VALID_ENV, PORT: "8080" }).oauth.publicBaseUrl).toBe("http://localhost:8080");
      expect(loadConfig({ ...VALID_ENV, PUBLIC_BASE_URL: "http://127.0.0.1:3000" }).oauth.publicBaseUrl).toBe(
        "http://127.0.0.1:3000",
      );
    });

    it("requires it in production, and allows plain http only on loopback", () => {
      const production = { ...VALID_ENV, ...PRODUCTION, VAULT_KEK_V1: randomBytes(32).toString("base64") };
      expect(configError({ ...production, PUBLIC_BASE_URL: undefined }).issues).toEqual([
        "PUBLIC_BASE_URL is required in production: MCP clients connect to <PUBLIC_BASE_URL>/mcp.",
      ]);
      // The docker compose stack runs with NODE_ENV=production on http://localhost.
      expect(loadConfig({ ...production, PUBLIC_BASE_URL: "http://localhost:3000" }).oauth.publicBaseUrl).toBe(
        "http://localhost:3000",
      );
      expect(configError({ ...VALID_ENV, PUBLIC_BASE_URL: "http://gatepoint.example.com" }).issues).toEqual([
        "PUBLIC_BASE_URL must use https (http is accepted only for localhost, 127.0.0.1 and [::1]).",
      ]);
      for (const value of ["https://gatepoint.example.com/gw", "https://gatepoint.example.com/?a=1", "not a url"]) {
        expect(configError({ ...VALID_ENV, PUBLIC_BASE_URL: value }).issues[0]).toMatch(/^PUBLIC_BASE_URL must be/);
      }
    });

    it("accepts OAUTH_CIMD_DEV_ALLOW_HOSTS outside production only", () => {
      expect(
        loadConfig({ ...VALID_ENV, OAUTH_CIMD_DEV_ALLOW_HOSTS: "127.0.0.1:4555, Localhost:80" }).oauth,
      ).toMatchObject({
        cimdDevAllowHosts: ["127.0.0.1:4555", "localhost:80"],
      });
      expect(configError({ ...VALID_ENV, OAUTH_CIMD_DEV_ALLOW_HOSTS: "127.0.0.1" }).issues).toEqual([
        'OAUTH_CIMD_DEV_ALLOW_HOSTS entries must be host:port (got "127.0.0.1").',
      ]);
      expect(
        configError({
          ...VALID_ENV,
          ...PRODUCTION,
          VAULT_KEK_V1: randomBytes(32).toString("base64"),
          OAUTH_CIMD_DEV_ALLOW_HOSTS: "127.0.0.1:4555",
        }).issues,
      ).toEqual(["OAUTH_CIMD_DEV_ALLOW_HOSTS must not be set in production."]);
    });
  });

  describe("email", () => {
    it("is off (emails are logged) when RESEND_API_KEY and EMAIL_FROM are both unset", () => {
      expect(loadConfig(VALID_ENV).email).toBeNull();
      expect(loadConfig({ ...VALID_ENV, RESEND_API_KEY: " ", EMAIL_FROM: "" }).email).toBeNull();
    });

    it("reads the key and the From address, and keeps the key out of JSON", () => {
      const email = loadConfig({
        ...VALID_ENV,
        RESEND_API_KEY: "re_secret_value",
        EMAIL_FROM: "Gatepoint <noreply@mail.gatepoint.dev>",
      }).email;
      expect(email).toMatchObject({ apiKey: "re_secret_value", from: "Gatepoint <noreply@mail.gatepoint.dev>" });
      expect(JSON.stringify(email)).not.toContain("re_secret_value");
      expect(
        loadConfig({ ...VALID_ENV, RESEND_API_KEY: "re_x", EMAIL_FROM: "noreply@mail.gatepoint.dev" }).email,
      ).toMatchObject({ from: "noreply@mail.gatepoint.dev" });
    });

    it("refuses one without the other, and a From that is not an address", () => {
      const both = "RESEND_API_KEY and EMAIL_FROM must be set together (or both left unset, to log emails instead).";
      expect(configError({ ...VALID_ENV, RESEND_API_KEY: "re_x" }).issues).toEqual([both]);
      expect(configError({ ...VALID_ENV, EMAIL_FROM: "noreply@mail.gatepoint.dev" }).issues).toEqual([both]);
      for (const from of ["Gatepoint", "Gatepoint <not-an-address>", "a@b.dev, c@d.dev", "Gate\npoint <a@b.dev>"]) {
        expect(configError({ ...VALID_ENV, RESEND_API_KEY: "re_x", EMAIL_FROM: from }).issues).toEqual([
          'EMAIL_FROM must be an address, or a name and an address: "Gatepoint <noreply@example.com>".',
        ]);
      }
    });
  });
});
