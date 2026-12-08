// "Connect Gmail" without a database: the routes answer 503 when Google OAuth is not
// configured, the requested scopes come from the connector manifest, and OAuth codes are
// scrubbed from logged URLs. The end-to-end flow is in connections/google.db.test.ts.
import { CONNECTORS, gmailConnector } from "@gatepoint/connectors";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { googleOAuthScopes } from "../../connections/google";
import { scrubUrl } from "../../lib/logger";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";
// Empty, not deleted, so a GOOGLE_CLIENT_* in a local gateway/.env cannot come back when the
// config or Prisma Client loads that file. The config treats empty as unset.
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";

const { createApp } = await import("../../app");
const app = createApp();

describe("Google OAuth not configured", () => {
  it.each(["/v1/connections/google/start", "/v1/connections/google/callback?code=x&state=y"])(
    "GET %s answers 503 google_oauth_not_configured",
    async (path) => {
      const response = await request(app).get(path);
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe("google_oauth_not_configured");
      expect(response.headers.location).toBeUndefined();
    },
  );
});

describe("googleOAuthScopes", () => {
  it("is openid email plus every scope of the connectors Google serves, once each", async () => {
    const google = CONNECTORS.filter((manifest) => manifest.connect?.provider === "google");
    expect(google.map((manifest) => manifest.id)).toEqual(["gmail", "calendar", "drive", "sheets"]);
    const manifestScopes = new Set(google.flatMap((manifest) => manifest.actions.flatMap((action) => action.scopes)));
    const scopes = await googleOAuthScopes();

    expect(scopes.slice(0, 2)).toEqual(["openid", "email"]);
    expect(new Set(scopes.slice(2))).toEqual(manifestScopes);
    expect(scopes).toHaveLength(2 + manifestScopes.size);
    expect(scopes).toContain("https://www.googleapis.com/auth/gmail.send");
  });

  it("asks for one connector's scopes only when it names one (incremental consent)", async () => {
    const gmail = new Set(gmailConnector.actions.flatMap((action) => action.scopes));
    expect(new Set((await googleOAuthScopes("gmail")).slice(2))).toEqual(gmail);
    const drive = await googleOAuthScopes("drive");
    expect(drive.some((scope) => scope.includes("/auth/drive"))).toBe(true);
    expect(drive.some((scope) => scope.includes("gmail"))).toBe(false);
  });
});

describe("scrubUrl", () => {
  it("redacts OAuth codes, states and tokens in query strings and leaves the rest", () => {
    expect(scrubUrl("/v1/connections/google/callback?state=s3cret&code=4/0Abc&scope=email")).toBe(
      "/v1/connections/google/callback?state=%5BREDACTED%5D&code=%5BREDACTED%5D&scope=email",
    );
    expect(scrubUrl("/v1/x?Access_Token=abc")).toBe("/v1/x?Access_Token=%5BREDACTED%5D");
    expect(scrubUrl("/v1/dashboard/agents?limit=5")).toBe("/v1/dashboard/agents?limit=5");
    expect(scrubUrl("/health")).toBe("/health");
  });
});
