// "Connect GitHub" without a database: the routes answer 503 when no GitHub App is configured, and
// installation permissions become scopes. The end-to-end flow is in connections/github.db.test.ts.
import request from "supertest";
import { describe, expect, it } from "vitest";

import { permissionScopes } from "../../connections/github";
import { connectAvailable } from "../../connections/providers";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";
process.env.CONNECTOR_MODE = "real";
// Empty, not deleted, so values in a local gateway/.env cannot come back. Empty means unset.
for (const name of ["GITHUB_APP_ID", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_SLUG"]) {
  process.env[name] = "";
}

const { createApp } = await import("../../app");
const app = createApp();

describe("GitHub App not configured", () => {
  it.each(["/v1/connections/github/start", "/v1/connections/github/callback?code=x&state=y"])(
    "GET %s answers 503 github_app_not_configured",
    async (path) => {
      const response = await request(app).get(path);
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe("github_app_not_configured");
      expect(response.headers.location).toBeUndefined();
    },
  );

  it("is listed as not available to connect", () => {
    expect(connectAvailable("github")).toBe(false);
  });
});

describe("permissionScopes", () => {
  it("turns installation permissions into sorted scopes, where write includes read", () => {
    expect(
      permissionScopes([
        { contents: "write", metadata: "read" },
        { issues: "read", administration: "admin", contents: "read" },
      ]),
    ).toEqual([
      "administration:admin",
      "administration:read",
      "administration:write",
      "contents:read",
      "contents:write",
      "issues:read",
      "metadata:read",
    ]);
    expect(permissionScopes([])).toEqual([]);
  });
});
