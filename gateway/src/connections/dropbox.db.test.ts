// Dropbox as a connect provider, end to end against a real Postgres and a local stand-in for Dropbox's
// token endpoint and users/get_current_account: the authorization URL (scopes, PKCE, offline access),
// the code exchange, the account check, refresh without rotation, and the cases that store nothing.
import { randomBytes } from "crypto";
import { createServer, type IncomingMessage, type Server } from "http";
import type { AddressInfo } from "net";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

interface Recorded {
  path: string;
  headers: IncomingMessage["headers"];
  form: Record<string, string>;
}

const recorded: Recorded[] = [];
let tokenResponse: () => { status: number; body: unknown } = () => ({ status: 500, body: {} });
let revokeResponse: () => { status: number; body: unknown } = () => ({ status: 200, body: null });
let account: () => { status: number; body: unknown } = () => ({
  status: 200,
  body: { account_id: "dbid:priya", email: "Priya@Acme.com", email_verified: true, name: { display_name: "Priya" } },
});

const server: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  recorded.push({ path: req.url ?? "", headers: req.headers, form: Object.fromEntries(new URLSearchParams(text)) });
  const { status, body } =
    req.url === "/2/users/get_current_account"
      ? account()
      : req.url === "/2/auth/token/revoke"
        ? revokeResponse()
        : tokenResponse();
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

process.env.DROPBOX_APP_KEY = "dropbox-app-key";
process.env.DROPBOX_APP_SECRET = "dropbox-app-secret";
process.env.DROPBOX_AUTH_URL = `${base}/oauth2/authorize`;
process.env.DROPBOX_TOKEN_URL = `${base}/oauth2/token`;
process.env.DROPBOX_API_URL = base;

const { dropboxProvider } = await import("./dropbox");
const { OAuth2AuthorizationError } = await import("./oauth2");
const { connectAvailable, providerEntry } = await import("./providers");
const { getConfig } = await import("../config");
const { createLogger } = await import("../lib/logger");

const TOKENS = {
  access_token: "sl.access-1",
  token_type: "bearer",
  expires_in: 14400,
  refresh_token: "dropbox-refresh-1",
  scope: "account_info.read files.content.read files.content.write files.metadata.read sharing.read sharing.write",
  account_id: "dbid:priya",
  uid: "12345",
};

describe.skipIf(!databaseUrl)("Dropbox on the OAuth 2.0 helper (real database, local Dropbox)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "dropbox-oauth");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    recorded.length = 0;
    dropboxProvider.clearAccessTokenCache();
    tokenResponse = () => ({ status: 200, body: TOKENS });
  });

  async function connect(userId: string) {
    const url = new URL(await dropboxProvider.start({ tenantId: t.tenantId, userId, connectorId: "dropbox" }));
    return dropboxProvider.complete({
      tenantId: t.tenantId,
      userId,
      query: { code: "the-code", state: url.searchParams.get("state")! },
      boundState: url.searchParams.get("state")!,
    });
  }

  it("is a configured connect provider with a dashboard setup", () => {
    expect(providerEntry("dropbox")).toMatchObject({ name: "Dropbox", setup: { name: "Dropbox" } });
    expect(connectAvailable("dropbox")).toBe(true);
  });

  it("asks for offline access with PKCE and exactly the scopes the Dropbox actions need", async () => {
    const url = new URL(await dropboxProvider.start({ tenantId: t.tenantId, userId: t.userIds.viewer }));
    expect(url.origin + url.pathname).toBe(`${base}/oauth2/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "dropbox-app-key",
      redirect_uri: `${getConfig().oauth.publicBaseUrl}/v1/connections/dropbox/callback`,
      response_type: "code",
      scope: "account_info.read files.content.read files.content.write files.metadata.read sharing.read sharing.write",
      token_access_type: "offline",
      state: expect.any(String),
      code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      code_challenge_method: "S256",
    });
  });

  it("exchanges the code with the verifier, checks the account, and stores one connection", async () => {
    const completed = await connect(t.userIds.admin);

    const [exchange, lookup] = recorded;
    expect(exchange.path).toBe("/oauth2/token");
    expect(exchange.form).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: `${getConfig().oauth.publicBaseUrl}/v1/connections/dropbox/callback`,
      code_verifier: expect.stringMatching(/^[A-Za-z0-9_-]{64}$/),
      client_id: "dropbox-app-key",
      client_secret: "dropbox-app-secret",
    });
    expect(lookup.path).toBe("/2/users/get_current_account");
    expect(lookup.headers.authorization).toBe("Bearer sl.access-1");

    expect(completed).toMatchObject({ created: true, connectorId: "dropbox" });
    expect(completed.connection).toMatchObject({
      connectorId: "dropbox",
      externalAccountId: "dbid:priya",
      externalEmail: "priya@acme.com",
      status: "ACTIVE",
    });
    expect(completed.connection.grantedScopes).toEqual(TOKENS.scope.split(" "));

    // The access token from the exchange is never stored; a tool call refreshes, and Dropbox does not
    // rotate the refresh token, so the same one is used again next time.
    const ref = { tenantId: t.tenantId, connectionId: completed.connection.id };
    tokenResponse = () => ({
      status: 200,
      body: { access_token: "sl.access-2", token_type: "bearer", expires_in: 14400 },
    });
    recorded.length = 0;
    expect((await dropboxProvider.getAccessToken(ref)).accessToken).toBe("sl.access-2");
    expect(recorded[0].form).toMatchObject({ grant_type: "refresh_token", refresh_token: "dropbox-refresh-1" });
    tokenResponse = () => ({
      status: 200,
      body: { access_token: "sl.access-3", token_type: "bearer", expires_in: 14400 },
    });
    recorded.length = 0;
    expect((await dropboxProvider.getAccessToken(ref, { forceRefresh: true })).accessToken).toBe("sl.access-3");
    expect(recorded[0].form).toMatchObject({ refresh_token: "dropbox-refresh-1" });
  });

  it("revokes the grant at Dropbox on disconnect, with a fresh access token, and deletes the credential", async () => {
    const completed = await connect(t.userIds.viewer);
    tokenResponse = () => ({
      status: 200,
      body: { access_token: "sl.access-revoke", token_type: "bearer", expires_in: 14400 },
    });
    recorded.length = 0;
    const result = await providerEntry("dropbox")!.revoke(completed.connection, createLogger({ level: "silent" }), {
      revokedByUserId: t.userIds.viewer,
    });
    expect(result).toEqual({ upstreamRevoked: true });
    expect(recorded.map((r) => r.path)).toEqual(["/oauth2/token", "/2/auth/token/revoke"]);
    expect(recorded[1].headers.authorization).toBe("Bearer sl.access-revoke");
    await expect(
      prisma.connection.findUniqueOrThrow({ where: { id: completed.connection.id } }),
    ).resolves.toMatchObject({ status: "REVOKED" });
  });

  it("NEGATIVE: still disconnects when Dropbox refuses the revoke", async () => {
    const completed = await connect(t.userIds.viewer);
    revokeResponse = () => ({ status: 401, body: { error_summary: "invalid_access_token/" } });
    try {
      const result = await providerEntry("dropbox")!.revoke(completed.connection, createLogger({ level: "silent" }), {
        revokedByUserId: null,
      });
      expect(result).toEqual({ upstreamRevoked: false });
      await expect(
        prisma.connection.findUniqueOrThrow({ where: { id: completed.connection.id } }),
      ).resolves.toMatchObject({ status: "REVOKED" });
    } finally {
      revokeResponse = () => ({ status: 200, body: null });
    }
  });

  it("NEGATIVE: refuses a connect without a refresh token, and stores nothing", async () => {
    const before = await prisma.connection.count({ where: { tenantId: t.tenantId } });
    tokenResponse = () => ({ status: 200, body: { ...TOKENS, refresh_token: undefined } });
    await expect(connect(t.userIds.reviewer)).rejects.toSatisfy(
      (thrown) => thrown instanceof OAuth2AuthorizationError && thrown.code === "no_refresh_token",
    );
    expect(await prisma.connection.count({ where: { tenantId: t.tenantId } })).toBe(before);
  });

  it("NEGATIVE: refuses an account that is not the one the token was issued for, or no account at all", async () => {
    const before = await prisma.connection.count({ where: { tenantId: t.tenantId } });
    account = () => ({ status: 200, body: { account_id: "dbid:someone-else", email: "x@evil.example" } });
    await expect(connect(t.userIds.reviewer)).rejects.toSatisfy(
      (thrown) => thrown instanceof OAuth2AuthorizationError && thrown.code === "account_lookup_failed",
    );
    account = () => ({ status: 401, body: { error_summary: "invalid_access_token/" } });
    await expect(connect(t.userIds.reviewer)).rejects.toSatisfy(
      (thrown) => thrown instanceof OAuth2AuthorizationError && thrown.code === "account_lookup_failed",
    );
    expect(await prisma.connection.count({ where: { tenantId: t.tenantId } })).toBe(before);
  });
});
