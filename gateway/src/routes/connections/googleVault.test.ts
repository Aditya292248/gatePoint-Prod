// With a Google client but no vault key, "Connect Gmail" answers 503 vault_not_configured up
// front instead of failing after the user has consented on Google's screen.
import request from "supertest";
import { describe, expect, it } from "vitest";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET ??= "test-jwt-secret";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";
process.env.GOOGLE_CLIENT_ID = "client.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "client-secret";
// Empty, not deleted: getConfig() and Prisma Client both load gateway/.env without overriding
// variables that are present, so a deleted key would come back from a developer's local .env.
// The config treats an empty key (and an empty current version) as unset.
for (const name of Object.keys(process.env).filter((key) => key.startsWith("VAULT_KEK_"))) {
  process.env[name] = "";
}
process.env.VAULT_KEK_V1 = "";
process.env.VAULT_KEK_CURRENT_VERSION = "";

const { createApp } = await import("../../app");

describe("Google OAuth without a vault key", () => {
  it("answers 503 vault_not_configured", async () => {
    const response = await request(createApp()).get("/v1/connections/google/start");
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("vault_not_configured");
  });
});
