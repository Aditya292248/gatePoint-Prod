// Callbacks follow PUBLIC_BASE_URL, and a connect that never came back can be told apart, against a
// real Postgres and a local fake of Google's token endpoint (test/fakeGoogle.ts).
//
// The gateway runs behind a public host (PUBLIC_BASE_URL=https://x.example, as behind a tunnel) with
// Google's client in the environment and no GOOGLE_REDIRECT_URI. Negative case for the old bug: the
// authorize URL must not carry a localhost redirect_uri. The redirect URIs sent (Connect and Sign in
// with Google) must be exactly the callback URLs Gateway setup lists (providerCallbackUrlList, which
// GET /v1/admin/providers sends). Then: an attempt whose browser never reached the callback is
// listed by GET /v1/dashboard/connect-attempts, a provider error that means the app is set up wrong
// comes back as its own code, and either outcome of the callback clears the attempt.
import { randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ROOT_TOKEN,
  cleanupTenants,
  connectStateCookieHeader,
  seedTenant,
  useTestDatabase,
  type SeededTenant,
} from "../test/db";
import { FakeGoogle } from "../test/fakeGoogle";

const PUBLIC_BASE_URL = "https://x.example";
const CONNECT_CALLBACK = `${PUBLIC_BASE_URL}/v1/connections/google/callback`;
const SIGNIN_CALLBACK = `${PUBLIC_BASE_URL}/v1/portal/google/callback`;
const CLIENT_ID = "public-host.apps.googleusercontent.com";
const CLIENT_SECRET = "public-host-secret";
const WEB_APP_URL = "http://web.test";

const fake = new FakeGoogle(CLIENT_ID, CLIENT_SECRET, CONNECT_CALLBACK);
await fake.listen();

process.env.PUBLIC_BASE_URL = PUBLIC_BASE_URL;
process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
process.env.GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
// Empty, not deleted, so a value in a local gateway/.env cannot come back: no override.
process.env.GOOGLE_REDIRECT_URI = "";
process.env.GOOGLE_SIGNIN_REDIRECT_URI = "";
process.env.GOOGLE_AUTH_URL = `${fake.baseUrl}/auth`;
process.env.GOOGLE_TOKEN_URL = `${fake.baseUrl}/token`;
process.env.GOOGLE_REVOKE_URL = `${fake.baseUrl}/revoke`;
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { providerCallbackUrlList } = await import("../providers/credentials");

describe.skipIf(!databaseUrl)("callback URLs on a public host, and unfinished connects (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const attempts = (token: string) => request(app).get("/v1/dashboard/connect-attempts").set(as(token));

  beforeAll(async () => {
    app = createApp({ logger: createLogger({ level: "silent" }) });
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "callbackurls");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.oAuthState.deleteMany({ where: { tenantId: t?.tenantId } });
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
    await fake.close();
  });

  async function start(token: string): Promise<URL> {
    const response = await request(app)
      .get("/v1/connections/google/start")
      .query({ connector: "gmail" })
      .set(as(token));
    expect(response.status, JSON.stringify(response.body)).toBe(302);
    return new URL(response.headers.location);
  }

  it("sends Google <PUBLIC_BASE_URL>/v1/connections/google/callback, never localhost, and Gateway setup lists that URL", async () => {
    const authUrl = await start(t.tokens.viewer);
    const redirectUri = authUrl.searchParams.get("redirect_uri");
    expect(redirectUri).toBe(CONNECT_CALLBACK);
    expect(redirectUri).not.toContain("localhost");
    expect(providerCallbackUrlList("google")).toEqual([CONNECT_CALLBACK, SIGNIN_CALLBACK]);
    expect(providerCallbackUrlList("google")[0]).toBe(redirectUri);
  });

  it("sends Sign in with Google the second listed callback URL", async () => {
    const response = await request(app).get("/v1/portal/google/start");
    expect(response.status, JSON.stringify(response.body)).toBe(302);
    const redirectUri = new URL(response.headers.location).searchParams.get("redirect_uri");
    expect(redirectUri).toBe(SIGNIN_CALLBACK);
    expect(providerCallbackUrlList("google")[1]).toBe(redirectUri);
  });

  it("lists an attempt that never reached the callback, for its own user only", async () => {
    await prisma.oAuthState.deleteMany({ where: { tenantId: t.tenantId } });
    const before = Date.now();
    await start(t.tokens.admin);

    const mine = await attempts(t.tokens.admin);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.headers["cache-control"]).toBe("no-store");
    expect(mine.body.unfinished).toEqual([
      { provider: "google", connector_id: "gmail", started_at: expect.any(String) },
    ]);
    expect(Date.parse(mine.body.unfinished[0].started_at)).toBeGreaterThanOrEqual(before - 1000);

    // Another member of the same workspace has no attempt of their own.
    expect((await attempts(t.tokens.viewer)).body.unfinished).toEqual([]);
  });

  it("refuses the root token and personal access tokens (negative case)", async () => {
    const pat = await request(app).get("/v1/dashboard/connect-attempts").set("Authorization", `Bearer ${t.tokens.pat}`);
    expect([401, 403]).toContain(pat.status);
    const root = await request(app)
      .get("/v1/dashboard/connect-attempts")
      .set({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId });
    expect([401, 403]).toContain(root.status);
    expect(root.body.unfinished).toBeUndefined();
  });

  it("names a callback URL Google refused as redirect_uri_mismatch, and the attempt is no longer unfinished", async () => {
    await prisma.oAuthState.deleteMany({ where: { tenantId: t.tenantId } });
    const authUrl = await start(t.tokens.admin);
    expect((await attempts(t.tokens.admin)).body.unfinished).toHaveLength(1);

    const response = await request(app)
      .get("/v1/connections/google/callback")
      .query({ error: "redirect_uri_mismatch", state: authUrl.searchParams.get("state")! })
      .set(as(t.tokens.admin))
      // The browser that started the flow holds its state cookie.
      .set("Cookie", connectStateCookieHeader(authUrl.searchParams.get("state")!));
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?error=redirect_uri_mismatch&connector=gmail`);
    expect((await attempts(t.tokens.admin)).body.unfinished).toEqual([]);
  });

  it("names a client the provider does not know as invalid_client", async () => {
    const authUrl = await start(t.tokens.admin);
    const response = await request(app)
      .get("/v1/connections/google/callback")
      .query({ error: "unauthorized_client", state: authUrl.searchParams.get("state")! })
      .set(as(t.tokens.admin))
      // The browser that started the flow holds its state cookie.
      .set("Cookie", connectStateCookieHeader(authUrl.searchParams.get("state")!));
    expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?error=invalid_client&connector=gmail`);
  });

  it("connects through the public callback, and a successful connect clears the attempt", async () => {
    const authUrl = await start(t.tokens.admin);
    const code = fake.issueCode({
      codeChallenge: authUrl.searchParams.get("code_challenge")!,
      sub: `sub-${randomBytes(6).toString("hex")}`,
      email: `public-${randomBytes(4).toString("hex")}@gmail.example.test`,
      scope: "openid https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/userinfo.email",
    });
    const response = await request(app)
      .get("/v1/connections/google/callback")
      .query({ code, state: authUrl.searchParams.get("state")! })
      .set(as(t.tokens.admin))
      // The browser that started the flow holds its state cookie.
      .set("Cookie", connectStateCookieHeader(authUrl.searchParams.get("state")!));
    expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?connected=gmail`);
    expect((await attempts(t.tokens.admin)).body.unfinished).toEqual([]);
  });
});
