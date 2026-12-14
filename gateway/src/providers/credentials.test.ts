// The credential resolver without a database: which source wins (env, dashboard, none), how values
// are checked against a provider's setup spec, and the encryption of a provider's blob.
//
// The environment here sets Google only, so Google shows the environment winning over saved values,
// GitHub the dashboard, and Slack neither. Rows come from a stand-in for the providerSetting table.
// Negative cases: a blob sealed for one provider does not open as another's (tampered AAD), a
// modified ciphertext does not open, unknown and missing fields and a non-numeric App ID are refused,
// a row that stops decrypting does not turn its provider off, and a refresh that read the table
// before a save does not put the old values back.
import { randomBytes } from "crypto";
import type { ProviderSetting } from "@prisma/client";
import { afterEach, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "postgresql://unused:unused@localhost:5432/unused";
process.env.ROOT_ADMIN_TOKEN = "test-root-token";
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
process.env.CONNECTOR_MODE = "real";
process.env.PUBLIC_BASE_URL = "https://gatepoint.example.test";
process.env.GOOGLE_CLIENT_ID = "env-client.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "env-google-secret";
for (const name of ["GITHUB_APP_ID", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_SLUG"]) {
  process.env[name] = "";
}
for (const name of ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_SIGNING_SECRET", "GOOGLE_REDIRECT_URI"]) {
  process.env[name] = "";
}

const credentials = await import("./credentials");
const { createLogger } = await import("../lib/logger");
const quiet = createLogger({ level: "silent" });

const GITHUB_VALUES = {
  appId: "123456",
  clientId: "Iv1.dashboard",
  clientSecret: "dash-gh-secret",
  slug: "my-gatepoint",
};
const GOOGLE_VALUES = { clientId: "dash-client.apps.googleusercontent.com", clientSecret: "dash-google-secret" };

function row(provider: string, values: Record<string, string>): ProviderSetting {
  return {
    provider,
    ...credentials.sealProviderValues(provider, values),
    updatedByUserId: "user-1",
    updatedAt: new Date(),
  };
}

const tableWith = (rows: ProviderSetting[]) => ({
  providerSetting: { findMany: async () => rows } as never,
});

afterEach(() => credentials.resetProviderSettingsCache());

describe("providerCredentials: env wins, otherwise the dashboard, otherwise nothing", () => {
  it("uses the environment alone when nothing is saved", async () => {
    await credentials.loadProviderSettings(tableWith([]), quiet);
    expect(credentials.providerCredentials("google")).toEqual({
      clientId: "env-client.apps.googleusercontent.com",
      clientSecret: "env-google-secret",
    });
    expect(credentials.credentialSource("google")).toBe("env");
    expect(credentials.providerCredentials("github")).toBeNull();
    expect(credentials.credentialSource("github")).toBe("none");
  });

  it("keeps the environment's values for a provider it sets, whole, even with saved values", async () => {
    await credentials.loadProviderSettings(
      tableWith([row("google", GOOGLE_VALUES), row("github", GITHUB_VALUES)]),
      quiet,
    );
    expect(credentials.credentialSource("google")).toBe("env");
    expect(credentials.providerCredentials("google")?.clientId).toBe("env-client.apps.googleusercontent.com");
    expect(credentials.providerConfig("google")?.clientSecret).toBe("env-google-secret");
  });

  it("uses the dashboard's values where the environment sets nothing, as a full provider config", async () => {
    await credentials.loadProviderSettings(tableWith([row("github", GITHUB_VALUES)]), quiet);
    expect(credentials.credentialSource("github")).toBe("dashboard");
    expect(credentials.providerCredentials("github")).toEqual(GITHUB_VALUES);
    const github = credentials.providerConfig("github");
    expect(github).toMatchObject({
      mode: "real",
      appId: "123456",
      clientId: "Iv1.dashboard",
      slug: "my-gatepoint",
      redirectUri: "https://gatepoint.example.test/v1/connections/github/callback",
      apiUrl: "https://api.github.com",
    });
    // The same object until the values change (slack/api.ts caches its client by it).
    expect(credentials.providerConfig("github")).toBe(github);
    // Its secret stays out of logs, as the environment's does.
    expect(JSON.stringify(github)).not.toContain("dash-gh-secret");
  });

  it("answers null and none when neither sets a provider", async () => {
    await credentials.loadProviderSettings(tableWith([row("github", GITHUB_VALUES)]), quiet);
    expect(credentials.providerCredentials("slack")).toBeNull();
    expect(credentials.providerConfig("slack")).toBeNull();
    expect(credentials.credentialSource("slack")).toBe("none");
    expect(credentials.providerCredentials("nope")).toBeNull();
  });

  it("drops a provider when its saved values are cleared", async () => {
    await credentials.loadProviderSettings(tableWith([row("github", GITHUB_VALUES)]), quiet);
    await credentials.loadProviderSettings(tableWith([]), quiet);
    expect(credentials.providerConfig("github")).toBeNull();
  });

  it("keeps the last values, and logs an error, when a provider's row stops decrypting (negative case)", async () => {
    await credentials.loadProviderSettings(tableWith([row("github", GITHUB_VALUES)]), quiet);
    const before = credentials.providerConfig("github");
    const broken = row("github", { ...GITHUB_VALUES, clientId: "Iv1.unreadable" });
    broken.ciphertext[0] ^= 1;
    const logged: string[] = [];
    const log = createLogger({ level: "error", destination: { write: (line: string) => logged.push(line) } });

    await credentials.loadProviderSettings(tableWith([broken]), log);

    expect(credentials.credentialSource("github")).toBe("dashboard");
    expect(credentials.providerCredentials("github")).toEqual(GITHUB_VALUES);
    expect(credentials.providerConfig("github")).toBe(before);
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0])).toMatchObject({ level: 50, provider: "github" });
    expect(logged[0]).toMatch(/still using the last values read/);
    // A row deleted since still drops the provider.
    await credentials.loadProviderSettings(tableWith([]), quiet);
    expect(credentials.credentialSource("github")).toBe("none");
  });

  it("does not let a refresh that read the table before a save put the old values back (negative case)", async () => {
    let finishRefresh: (rows: ProviderSetting[]) => void = () => undefined;
    const slowRefresh = credentials.loadProviderSettings(
      { providerSetting: { findMany: () => new Promise((resolve) => (finishRefresh = resolve)) } as never },
      quiet,
    );
    // The save's own load starts later and finishes first.
    await credentials.loadProviderSettings(tableWith([row("github", GITHUB_VALUES)]), quiet);
    finishRefresh([]);
    await slowRefresh;
    expect(credentials.providerCredentials("github")).toEqual(GITHUB_VALUES);
  });

  it("leaves out a row that does not decrypt, instead of failing (negative case)", async () => {
    const tampered = { ...row("github", GITHUB_VALUES), provider: "slack" };
    await credentials.loadProviderSettings(tableWith([tampered]), quiet);
    expect(credentials.credentialSource("slack")).toBe("none");
    expect(credentials.credentialSource("github")).toBe("none");
  });
});

describe("checkProviderValues", () => {
  it("accepts every field of the spec, trimmed", () => {
    const check = credentials.checkProviderValues("github", { ...GITHUB_VALUES, clientId: "  Iv1.dashboard\n" }, null);
    expect(check).toEqual({ ok: true, values: GITHUB_VALUES });
  });

  it("keeps a saved value for a field left out or empty, so a secret need not be pasted again", () => {
    const check = credentials.checkProviderValues("github", { clientId: "Iv1.new", clientSecret: "" }, GITHUB_VALUES);
    expect(check).toEqual({ ok: true, values: { ...GITHUB_VALUES, clientId: "Iv1.new" } });
  });

  it("refuses an unknown field (negative case)", () => {
    expect(
      credentials.checkProviderValues("google", { ...GOOGLE_VALUES, redirectUri: "https://x" }, null),
    ).toMatchObject({
      ok: false,
      code: "unknown_field",
    });
  });

  it("refuses a missing field and names it (negative case)", () => {
    expect(credentials.checkProviderValues("google", { clientId: "only-the-id" }, null)).toEqual({
      ok: false,
      code: "missing_field",
      message: "Google needs Client secret.",
    });
  });

  it("refuses values config.ts would refuse from the environment, worded by field (negative case)", () => {
    expect(credentials.checkProviderValues("github", { ...GITHUB_VALUES, appId: "my-app" }, null)).toEqual({
      ok: false,
      code: "invalid_value",
      message: "App ID must be the app's numeric App ID.",
    });
  });

  it("refuses a value that is not the shape the provider guarantees, before any network (negative case)", () => {
    expect(credentials.checkProviderValues("google", { ...GOOGLE_VALUES, clientId: "asdf1234" }, null)).toEqual({
      ok: false,
      code: "invalid_value",
      message: "Client ID doesn't look right. Google client IDs end in .apps.googleusercontent.com.",
    });
    const slack = { clientId: "qwer5678", clientSecret: "s", signingSecret: "t" };
    expect(credentials.checkProviderValues("slack", slack, null)).toMatchObject({ code: "invalid_value" });
    expect(credentials.checkProviderValues("slack", { ...slack, clientId: "1234.5678" }, null)).toMatchObject({
      ok: true,
    });
  });

  it("still loads a row saved before the shape checks, so an upgrade turns no provider off", async () => {
    const older = { clientId: "slack-client", clientSecret: "slack-secret", signingSecret: "slack-signing" };
    await credentials.loadProviderSettings(tableWith([row("slack", older)]), quiet);
    expect(credentials.credentialSource("slack")).toBe("dashboard");
    expect(credentials.providerCredentials("slack")).toEqual(older);
  });

  it("refuses spaces, control characters, non-strings and a body that is not an object (negative case)", () => {
    expect(credentials.checkProviderValues("google", { ...GOOGLE_VALUES, clientId: "a b" }, null)).toMatchObject({
      code: "invalid_value",
    });
    expect(credentials.checkProviderValues("google", { ...GOOGLE_VALUES, clientId: "a\r\nb" }, null)).toMatchObject({
      code: "invalid_value",
    });
    expect(credentials.checkProviderValues("google", { ...GOOGLE_VALUES, clientId: 7 }, null)).toMatchObject({
      code: "invalid_value",
    });
    expect(credentials.checkProviderValues("google", ["x"], null)).toMatchObject({ code: "invalid_body" });
  });
});

describe("encryption of a provider's blob", () => {
  it("round-trips, and the ciphertext holds no value in the clear", () => {
    const sealed = credentials.sealProviderValues("github", GITHUB_VALUES);
    expect(sealed.ciphertext.toString("utf8")).not.toContain("dash-gh-secret");
    expect(credentials.openProviderValues("github", sealed)).toEqual(GITHUB_VALUES);
  });

  it("does not open for another provider: the AAD is instance|provider|<id> (negative case)", () => {
    const sealed = credentials.sealProviderValues("github", GITHUB_VALUES);
    expect(() => credentials.openProviderValues("google", sealed)).toThrow(/failed authentication/);
  });

  it("does not open once the ciphertext is modified (negative case)", () => {
    const sealed = credentials.sealProviderValues("google", GOOGLE_VALUES);
    sealed.ciphertext[0] ^= 1;
    expect(() => credentials.openProviderValues("google", sealed)).toThrow(/failed authentication/);
  });
});

describe("providerCallbackUrlList: the URLs Gateway setup lists are the ones the flows send", () => {
  it("lists the configured providers' redirect URIs, under PUBLIC_BASE_URL", async () => {
    await credentials.loadProviderSettings(tableWith([row("github", GITHUB_VALUES)]), quiet);
    const google = credentials.providerConfig("google");
    expect(credentials.providerCallbackUrlList("google")).toEqual([google?.redirectUri, google?.signInRedirectUri]);
    expect(credentials.providerCallbackUrlList("google")[0]).toBe(
      "https://gatepoint.example.test/v1/connections/google/callback",
    );
    expect(credentials.providerCallbackUrlList("github")).toEqual([credentials.providerConfig("github")?.redirectUri]);
    // Slack is not configured: the URLs its flows (approvals install, Connect Slack) will send once it is.
    expect(credentials.providerCallbackUrlList("slack")).toEqual([
      "https://gatepoint.example.test/v1/dashboard/slack/callback",
      "https://gatepoint.example.test/v1/connections/slack/callback",
    ]);
  });

  it("lists an explicit override for a provider the dashboard configures, as its flow sends it", async () => {
    process.env.GITHUB_REDIRECT_URI = "https://override.example/github/callback";
    try {
      await credentials.loadProviderSettings(tableWith([row("github", GITHUB_VALUES)]), quiet);
      expect(credentials.providerConfig("github")?.redirectUri).toBe("https://override.example/github/callback");
      expect(credentials.providerCallbackUrlList("github")).toEqual(["https://override.example/github/callback"]);
    } finally {
      process.env.GITHUB_REDIRECT_URI = "";
    }
  });
});
