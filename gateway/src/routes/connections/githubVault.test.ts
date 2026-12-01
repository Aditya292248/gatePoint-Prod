// With a GitHub App but no vault key, "Connect GitHub" answers 503 vault_not_configured up front
// instead of failing after the user has authorized the app on GitHub.
import request from "supertest";
import { describe, expect, it } from "vitest";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";
process.env.CONNECTOR_MODE = "real";
process.env.GITHUB_APP_ID = "123456";
process.env.GITHUB_APP_CLIENT_ID = "Iv23liTestClientId";
process.env.GITHUB_APP_CLIENT_SECRET = "github-client-secret";
process.env.GITHUB_APP_SLUG = "gatepoint-test";
// Empty, not deleted: a deleted key would come back from a developer's local .env.
for (const name of Object.keys(process.env).filter((key) => key.startsWith("VAULT_KEK_"))) {
  process.env[name] = "";
}
process.env.VAULT_KEK_V1 = "";
process.env.VAULT_KEK_CURRENT_VERSION = "";

const { createApp } = await import("../../app");
const { connectAvailable } = await import("../../connections/providers");

describe("GitHub App without a vault key", () => {
  it("answers 503 vault_not_configured", async () => {
    const response = await request(createApp()).get("/v1/connections/github/start");
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("vault_not_configured");
    expect(connectAvailable("github")).toBe(false);
  });
});
