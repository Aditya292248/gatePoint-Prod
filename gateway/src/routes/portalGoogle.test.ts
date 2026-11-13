// "Sign in with Google" without a database: with no Google client, both routes answer 503
// instead of redirecting anywhere, also under CONNECTOR_MODE=fake: the fake mailbox alone must
// not turn sign-in into an open door (that takes GOOGLE_SIGNIN_FAKE=true). The flow itself is in
// portal/googleSignIn.db.test.ts (and the fake sign-in in portal/googleSignInFake.db.test.ts).
import request from "supertest";
import { describe, expect, it } from "vitest";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET ??= "test-jwt-secret";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";
// Empty or set, not deleted, so values in a local gateway/.env cannot come back.
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";
process.env.CONNECTOR_MODE = "fake";
process.env.GOOGLE_SIGNIN_FAKE = "";

const { createApp } = await import("../app");
const app = createApp();

describe("Google sign-in not configured (CONNECTOR_MODE=fake, GOOGLE_SIGNIN_FAKE unset)", () => {
  it.each(["/v1/portal/google/start", "/v1/portal/google/callback?code=x&state=y"])(
    "GET %s answers 503 google_oauth_not_configured",
    async (path) => {
      const response = await request(app).get(path);
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe("google_oauth_not_configured");
      expect(response.headers.location).toBeUndefined();
    },
  );
});
