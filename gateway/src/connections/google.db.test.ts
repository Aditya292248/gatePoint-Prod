// "Connect Gmail" end to end against a real Postgres and a local HTTP fake of Google's token
// and revocation endpoints (test/fakeGoogle.ts). No module is mocked: the gateway's own fetch
// calls reach the fake through the GOOGLE_*_URL settings.
//
// Negative cases: a forged, reused, expired or other-user state, a Google error, a response
// without a refresh token, no Gmail scope and a foreign id_token each store nothing; DELETE
// with a cookie session but no CSRF token is refused; invalid_grant marks the connection ERROR.
import { createHash, randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { EXPIRED_STATE_GRACE_MS } from "../lib/stateSweep";
import {
  ROOT_TOKEN,
  cleanupTenants,
  connectStateCookieHeader,
  seedTenant,
  useTestDatabase,
  type SeededTenant,
} from "../test/db";
import { FakeGoogle, type IssueCodeOptions } from "../test/fakeGoogle";

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const CLIENT_SECRET = "test-client-secret";
const REDIRECT_URI = "http://localhost:3000/v1/connections/google/callback";
const WEB_APP_URL = "http://web.test";
const GMAIL_READONLY = "https://www.googleapis.com/auth/gmail.readonly";
const GMAIL_COMPOSE = "https://www.googleapis.com/auth/gmail.compose";
const GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send";
const FULL_GRANT = `openid ${GMAIL_READONLY} ${GMAIL_COMPOSE} ${GMAIL_SEND} https://www.googleapis.com/auth/userinfo.email`;

const fake = new FakeGoogle(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
await fake.listen();

process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
process.env.GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
process.env.GOOGLE_REDIRECT_URI = REDIRECT_URI;
process.env.GOOGLE_AUTH_URL = `${fake.baseUrl}/auth`;
process.env.GOOGLE_TOKEN_URL = `${fake.baseUrl}/token`;
process.env.GOOGLE_REVOKE_URL = `${fake.baseUrl}/revoke`;
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

// Every log line the app and the connection code write, at the most verbose level.
const logLines: string[] = [];
const { createLogger } = await import("../lib/logger");
const testLogger = createLogger({ level: "trace", destination: { write: (line: string) => logLines.push(line) } });

const { createApp } = await import("../app");
const google = await import("./google");

describe.skipIf(!databaseUrl)("Google connections (real database, fake Google)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });

  beforeAll(async () => {
    app = createApp({ logger: testLogger });
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "google");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
    await fake.close();
  });

  beforeEach(() => {
    google.clearGoogleAccessTokenCache();
  });

  // ?connector=gmail unless a case names another, as the dashboard's Connect button always sends one.
  async function start(token: string, query: Record<string, string> = {}): Promise<URL> {
    const response = await request(app)
      .get("/v1/connections/google/start")
      .query({ connector: "gmail", ...query })
      .set(as(token));
    expect(response.status, JSON.stringify(response.body)).toBe(302);
    return new URL(response.headers.location);
  }

  /** The callback in the browser that started the flow: it holds the state cookie /start set. */
  function callback(token: string, params: Record<string, string>, boundState: string | null = params.state ?? null) {
    const call = request(app).get("/v1/connections/google/callback").query(params).set(as(token));
    return boundState === null || params.state === undefined
      ? call
      : call.set("Cookie", connectStateCookieHeader(params.state, boundState));
  }

  function consent(authUrl: URL, options: Partial<IssueCodeOptions> = {}): string {
    return fake.issueCode({
      codeChallenge: authUrl.searchParams.get("code_challenge")!,
      sub: `sub-${randomBytes(6).toString("hex")}`,
      email: `someone-${randomBytes(4).toString("hex")}@gmail.example.test`,
      scope: FULL_GRANT,
      ...options,
    });
  }

  /** The full flow for one user: start, consent, callback. Returns the callback response. */
  async function connect(token: string, options: Partial<IssueCodeOptions> = {}) {
    const authUrl = await start(token);
    const code = consent(authUrl, options);
    return callback(token, { code, state: authUrl.searchParams.get("state")! });
  }

  const errorRedirect = (code: string) => `${WEB_APP_URL}/connections?error=${code}&connector=gmail`;

  async function tenantRows() {
    const [connections, credentials] = await Promise.all([
      prisma.connection.findMany({ where: { tenantId: t.tenantId }, orderBy: { createdAt: "asc" } }),
      prisma.vaultedCredential.findMany({ where: { tenantId: t.tenantId } }),
    ]);
    return { connections, credentials };
  }

  /** Asserts the step under test created no Connection or vault row. */
  async function expectNoNewRows(before: Awaited<ReturnType<typeof tenantRows>>) {
    const after = await tenantRows();
    expect(after.connections.map((c) => [c.id, c.status])).toEqual(before.connections.map((c) => [c.id, c.status]));
    expect(after.credentials.map((c) => c.id)).toEqual(before.credentials.map((c) => c.id));
  }

  describe("GET /v1/connections/google/start", () => {
    it("redirects to Google with offline access, consent, PKCE S256 and the manifest's Gmail scopes", async () => {
      // ?connector=gmail, as the dashboard's Connect button sends: Google is asked for Gmail's scopes only.
      const authUrl = await start(t.tokens.viewer, { connector: "gmail" });
      const params = Object.fromEntries(authUrl.searchParams);

      expect(`${authUrl.origin}${authUrl.pathname}`).toBe(`${fake.baseUrl}/auth`);
      expect(params).toMatchObject({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: "code",
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "true",
        code_challenge_method: "S256",
      });
      expect(params.scope.split(" ")).toEqual(["openid", "email", GMAIL_COMPOSE, GMAIL_READONLY, GMAIL_SEND]);
      expect(params.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // Stored hashed, bound to this user and tenant, for 10 minutes.
      const stateHash = createHash("sha256").update(params.state).digest("hex");
      const row = await prisma.oAuthState.findUniqueOrThrow({ where: { stateHash } });
      expect([row.tenantId, row.userId, row.connectorId]).toEqual([t.tenantId, t.userIds.viewer, "gmail"]);
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(10 * 60 * 1000);
      expect(await prisma.oAuthState.count({ where: { stateHash: params.state } })).toBe(0);
    });

    it("refuses the root token and personal access tokens: a connection belongs to a signed-in user", async () => {
      const pat = await request(app).get("/v1/connections/google/start").set(as(t.tokens.pat));
      const root = await request(app)
        .get("/v1/connections/google/start")
        .set({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId });
      expect([pat.status, root.status]).toEqual([403, 403]);
      expect(pat.headers.location).toBeUndefined();
    });

    it("requires a portal session", async () => {
      const response = await request(app).get("/v1/connections/google/start");
      expect(response.status).toBe(401);
    });
  });

  describe("GET /v1/connections/google/callback", () => {
    it("stores the Connection and an encrypted vault row, and no plaintext token in any column", async () => {
      const authUrl = await start(t.tokens.admin);
      const state = authUrl.searchParams.get("state")!;
      const code = consent(authUrl, { sub: "google-sub-admin", email: "Admin.Mailbox@Gmail.example.test" });

      const response = await callback(t.tokens.admin, { code, state });

      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?connected=gmail`);

      const connection = await prisma.connection.findFirstOrThrow({
        where: { tenantId: t.tenantId, userId: t.userIds.admin },
      });
      expect(connection).toMatchObject({
        connectorId: "google",
        externalAccountId: "google-sub-admin",
        externalEmail: "admin.mailbox@gmail.example.test",
        status: "ACTIVE",
        lastError: null,
      });
      expect(connection.grantedScopes).toEqual(
        [GMAIL_COMPOSE, GMAIL_READONLY, GMAIL_SEND, "https://www.googleapis.com/auth/userinfo.email", "openid"].sort(),
      );

      const credential = await prisma.vaultedCredential.findUniqueOrThrow({
        where: { ownerType_ownerId: { ownerType: "connection", ownerId: connection.id } },
      });
      expect(credential.tenantId).toBe(t.tenantId);

      // The decision log records the new connection by id, not by mailbox address.
      const added = await prisma.decisionLog.findMany({
        where: {
          tenantId: t.tenantId,
          kind: "connection.added",
          payload: { path: ["connectionId"], equals: connection.id },
        },
      });
      expect(added).toHaveLength(1);
      expect(added[0].payload).toMatchObject({
        connectorId: "google",
        ownerUserId: t.userIds.admin,
        grantedScopes: connection.grantedScopes,
        reconnected: false,
      });
      expect(JSON.stringify(added[0].payload)).not.toContain("mailbox");

      // The code was exchanged once, with the PKCE verifier for this state's challenge.
      const exchanges = fake.requestsTo("/token", "authorization_code").filter((r) => r.params.code === code);
      expect(exchanges).toHaveLength(1);
      expect(createHash("sha256").update(exchanges[0].params.code_verifier).digest("base64url")).toBe(
        authUrl.searchParams.get("code_challenge"),
      );

      // Scan every column of every table for the tokens Google issued (as text and as hex,
      // which is how bytea columns render).
      const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`
        SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
      const dump: string[] = [];
      for (const { table_name } of tables) {
        const rows = await prisma.$queryRawUnsafe<Array<{ row: string }>>(
          `SELECT row_to_json(t)::text AS row FROM "${table_name.replace(/"/g, '""')}" t`,
        );
        dump.push(...rows.map((r) => r.row));
      }
      const everything = dump.join("\n");
      const refreshToken = fake.refreshTokensIssued.at(-1)!;
      expect(everything).toContain(connection.id);
      for (const secret of [refreshToken, ...fake.issuedSecrets.filter((s) => s.startsWith("fake-access-"))]) {
        expect(everything).not.toContain(secret);
        expect(everything).not.toContain(Buffer.from(secret).toString("hex"));
      }

      // The state is gone, so the same callback cannot run twice.
      expect(await prisma.oAuthState.count({ where: { userId: t.userIds.admin } })).toBe(0);
    });

    it("reconnecting the same Google account updates the row and replaces the vaulted token", async () => {
      const before = await tenantRows();
      const existing = before.connections.find((c) => c.externalAccountId === "google-sub-admin")!;
      const oldCredential = before.credentials.find((c) => c.ownerId === existing.id)!;

      const response = await connect(t.tokens.admin, {
        sub: "google-sub-admin",
        email: "admin.mailbox@gmail.example.test",
        scope: `openid ${GMAIL_READONLY}`,
      });
      expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?connected=gmail`);

      const after = await tenantRows();
      expect(after.connections).toHaveLength(before.connections.length);
      const updated = after.connections.find((c) => c.id === existing.id)!;
      expect(updated.grantedScopes).toEqual([GMAIL_READONLY, "openid"]);
      const newCredential = after.credentials.find((c) => c.ownerId === existing.id)!;
      expect(Buffer.from(newCredential.ciphertext).equals(Buffer.from(oldCredential.ciphertext))).toBe(false);
      const added = await prisma.decisionLog.findMany({
        where: {
          tenantId: t.tenantId,
          kind: "connection.added",
          payload: { path: ["connectionId"], equals: existing.id },
        },
        orderBy: { seq: "asc" },
      });
      expect(added.map((entry) => (entry.payload as { reconnected: boolean }).reconnected)).toEqual([false, true]);

      const { accessToken } = await google.getGoogleAccessToken({ tenantId: t.tenantId, connectionId: existing.id });
      const refresh = fake.requestsTo("/token", "refresh_token").at(-1)!;
      expect(refresh.params.refresh_token).toBe(fake.refreshTokensIssued.at(-1));
      expect(accessToken).toMatch(/^fake-access-/);
    });

    it("rejects a forged state without calling Google or storing anything", async () => {
      const before = await tenantRows();
      const exchangesBefore = fake.requestsTo("/token").length;
      await start(t.tokens.viewer);

      const response = await callback(t.tokens.viewer, {
        code: "fake-code-attacker",
        state: randomBytes(32).toString("base64url"),
      });

      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(errorRedirect("invalid_state"));
      expect(fake.requestsTo("/token")).toHaveLength(exchangesBefore);
      await expectNoNewRows(before);
    });

    it("rejects a valid state from another browser (no state cookie, or another flow's), storing nothing", async () => {
      const before = await tenantRows();
      const exchangesBefore = fake.requestsTo("/token").length;
      const authUrl = await start(t.tokens.viewer);
      const state = authUrl.searchParams.get("state")!;
      const code = consent(authUrl);
      const other = (await start(t.tokens.viewer)).searchParams.get("state")!;

      const withoutCookie = await callback(t.tokens.viewer, { code, state }, null);
      expect(withoutCookie.headers.location).toBe(errorRedirect("invalid_state"));

      const second = await start(t.tokens.viewer);
      const secondState = second.searchParams.get("state")!;
      const wrongCookie = await callback(t.tokens.viewer, { code: consent(second), state: secondState }, other);
      expect(wrongCookie.headers.location).toBe(errorRedirect("invalid_state"));

      expect(fake.requestsTo("/token")).toHaveLength(exchangesBefore);
      await expectNoNewRows(before);
    });

    it("sets a per-flow state cookie on /start: HttpOnly, scoped to the callback, outliving the state", async () => {
      const startFlow = async () => {
        const started = await request(app)
          .get("/v1/connections/google/start")
          .query({ connector: "gmail" })
          .set(as(t.tokens.viewer));
        const state = new URL(started.headers.location).searchParams.get("state")!;
        const name = connectStateCookieHeader(state).split("=")[0];
        const cookie = ([] as string[])
          .concat(started.headers["set-cookie"] ?? [])
          .find((line) => line.startsWith(`${name}=`));
        return { state, name, cookie };
      };
      const first = await startFlow();
      expect(first.cookie).toContain(`${first.name}=${first.state}`);
      expect(first.cookie).toMatch(/HttpOnly/i);
      expect(first.cookie).toContain("Path=/v1/connections/google/callback");
      // The state lasts 10 minutes; the cookie lasts the sweep grace longer, so a slow consent
      // still answers state_expired rather than "another browser".
      expect(first.cookie).toMatch(/Max-Age=4200\b/);

      // A second flow in another tab gets its own cookie, so the first one can still finish.
      const second = await startFlow();
      expect(second.name).not.toBe(first.name);

      const done = await callback(t.tokens.viewer, { code: "fake-code-unused", state: first.state });
      const cleared = ([] as string[]).concat(done.headers["set-cookie"] ?? []);
      expect(cleared.some((line) => line.startsWith(`${first.name}=;`))).toBe(true);
    });

    it("rejects a missing state", async () => {
      const response = await callback(t.tokens.viewer, { code: "fake-code-attacker" });
      expect(response.headers.location).toBe(errorRedirect("invalid_state"));
    });

    it("rejects a reused state: the second callback stores nothing and never reaches Google", async () => {
      const authUrl = await start(t.tokens.viewer);
      const state = authUrl.searchParams.get("state")!;
      // The first use fails (the user denied consent), which still uses the state up.
      const denied = await callback(t.tokens.viewer, { error: "access_denied", state });
      expect(denied.headers.location).toBe(errorRedirect("access_denied"));

      const before = await tenantRows();
      const exchangesBefore = fake.requestsTo("/token").length;
      const replay = await callback(t.tokens.viewer, { code: consent(authUrl), state });

      expect(replay.headers.location).toBe(errorRedirect("invalid_state"));
      expect(fake.requestsTo("/token")).toHaveLength(exchangesBefore);
      await expectNoNewRows(before);
    });

    it("rejects replaying a successful callback", async () => {
      const authUrl = await start(t.tokens.viewer);
      const params = {
        code: consent(authUrl, { sub: "google-sub-viewer" }),
        state: authUrl.searchParams.get("state")!,
      };
      const first = await callback(t.tokens.viewer, params);
      expect(first.headers.location).toBe(`${WEB_APP_URL}/connections?connected=gmail`);

      const before = await tenantRows();
      const replay = await callback(t.tokens.viewer, params);
      expect(replay.headers.location).toBe(errorRedirect("invalid_state"));
      await expectNoNewRows(before);
    });

    it("rejects an expired state", async () => {
      const authUrl = await start(t.tokens.viewer);
      const state = authUrl.searchParams.get("state")!;
      const before = await tenantRows();
      const exchangesBefore = fake.requestsTo("/token").length;
      const code = consent(authUrl);

      // Move only this process's clock past the TTL: a row expired in the database could be swept
      // by another test file's /start meanwhile, which would answer invalid_state instead.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + google.OAUTH_STATE_TTL_MS + 1000 });
      let response: Awaited<ReturnType<typeof callback>>;
      try {
        response = await callback(t.tokens.viewer, { code, state });
      } finally {
        vi.useRealTimers();
      }

      expect(response.headers.location).toBe(errorRedirect("state_expired"));
      expect(fake.requestsTo("/token")).toHaveLength(exchangesBefore);
      await expectNoNewRows(before);
    });

    it("a just-expired state survives another user's start and still answers state_expired", async () => {
      const authUrl = await start(t.tokens.viewer);
      const state = authUrl.searchParams.get("state")!;
      await prisma.oAuthState.update({
        where: { stateHash: createHash("sha256").update(state).digest("hex") },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const abandoned = await prisma.oAuthState.create({
        data: {
          stateHash: randomBytes(32).toString("hex"),
          tenantId: t.tenantId,
          userId: t.userIds.viewer,
          connectorId: "gmail",
          codeVerifier: "abandoned",
          expiresAt: new Date(Date.now() - EXPIRED_STATE_GRACE_MS - 1000),
        },
      });

      // The worst interleaving of a concurrent connect start: its sweep runs before this callback.
      await start(t.tokens.admin);
      const response = await callback(t.tokens.viewer, { code: consent(authUrl), state });

      expect(response.headers.location).toBe(errorRedirect("state_expired"));
      // The sweep still deletes rows expired for longer than the grace.
      expect(await prisma.oAuthState.count({ where: { stateHash: abandoned.stateHash } })).toBe(0);
    });

    it("rejects a state issued to another user's session", async () => {
      const authUrl = await start(t.tokens.admin);
      const before = await tenantRows();
      const exchangesBefore = fake.requestsTo("/token").length;

      // The viewer's browser completes the admin's authorization.
      const response = await callback(t.tokens.viewer, {
        code: consent(authUrl),
        state: authUrl.searchParams.get("state")!,
      });

      expect(response.headers.location).toBe(errorRedirect("invalid_state"));
      expect(fake.requestsTo("/token")).toHaveLength(exchangesBefore);
      await expectNoNewRows(before);
    });

    it("rejects a callback carrying a Google error", async () => {
      const authUrl = await start(t.tokens.viewer);
      const before = await tenantRows();
      const response = await callback(t.tokens.viewer, {
        error: "invalid_scope",
        state: authUrl.searchParams.get("state")!,
      });
      expect(response.headers.location).toBe(errorRedirect("google_error"));
      await expectNoNewRows(before);
    });

    it("stores nothing when Google returns no refresh token", async () => {
      const before = await tenantRows();
      const response = await connect(t.tokens.viewer, { omitRefreshToken: true, sub: "google-sub-no-refresh" });
      expect(response.headers.location).toBe(errorRedirect("no_refresh_token"));
      await expectNoNewRows(before);
    });

    it("stores nothing when no Gmail scope was granted", async () => {
      const before = await tenantRows();
      const response = await connect(t.tokens.viewer, {
        scope: "openid https://www.googleapis.com/auth/userinfo.email",
      });
      expect(response.headers.location).toBe(errorRedirect("scope_not_granted"));
      await expectNoNewRows(before);
    });

    it("stores nothing when the id_token was issued to another client", async () => {
      const before = await tenantRows();
      const response = await connect(t.tokens.viewer, { idTokenClaims: { aud: "someone-else", azp: "someone-else" } });
      expect(response.headers.location).toBe(errorRedirect("invalid_id_token"));
      await expectNoNewRows(before);
    });
  });

  // Inline "Connect Gmail" on the MCP consent screen: the flow returns to the page it started on.
  describe("return_to", () => {
    const CONSENT_PATH = "/connect/consent?request=req-123";
    const stateRow = (authUrl: URL) =>
      prisma.oAuthState.findUniqueOrThrow({
        where: { stateHash: createHash("sha256").update(authUrl.searchParams.get("state")!).digest("hex") },
      });

    it("stores the return path with the state, and the callback redirects there with connected=gmail", async () => {
      const authUrl = await start(t.tokens.viewer, { return_to: CONSENT_PATH });
      expect((await stateRow(authUrl)).returnPath).toBe(CONSENT_PATH);

      const response = await callback(t.tokens.viewer, {
        code: consent(authUrl),
        state: authUrl.searchParams.get("state")!,
      });

      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${WEB_APP_URL}/connect/consent?request=req-123&connected=gmail`);
    });

    it("sends a failed flow back to the return path too, with the error", async () => {
      const authUrl = await start(t.tokens.viewer, { return_to: CONSENT_PATH });
      const response = await callback(t.tokens.viewer, {
        error: "access_denied",
        state: authUrl.searchParams.get("state")!,
      });
      expect(response.headers.location).toBe(
        `${WEB_APP_URL}/connect/consent?request=req-123&error=access_denied&connector=gmail`,
      );
    });

    it("keeps the Connections page when the flow started without one", async () => {
      const authUrl = await start(t.tokens.viewer);
      expect((await stateRow(authUrl)).returnPath).toBeNull();
      const response = await callback(t.tokens.viewer, {
        code: consent(authUrl),
        state: authUrl.searchParams.get("state")!,
      });
      expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?connected=gmail`);
    });

    it("never takes the destination from the callback's own query", async () => {
      const authUrl = await start(t.tokens.viewer);
      const response = await callback(t.tokens.viewer, {
        code: consent(authUrl),
        state: authUrl.searchParams.get("state")!,
        return_to: CONSENT_PATH,
        returnTo: "https://evil.example/",
      });
      expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?connected=gmail`);
    });

    it("ignores the stored path of a state issued to another user's session", async () => {
      const authUrl = await start(t.tokens.admin, { return_to: CONSENT_PATH });
      const response = await callback(t.tokens.viewer, {
        code: consent(authUrl),
        state: authUrl.searchParams.get("state")!,
      });
      expect(response.headers.location).toBe(errorRedirect("invalid_state"));
    });

    it.each([
      ["an absolute URL", "https://evil.example/steal"],
      ["a protocol-relative URL", "//evil.example"],
      ["a protocol-relative URL with a path", "//evil.example/connect/consent"],
      ["a backslash after the slash", "/\\evil.example"],
      ["a leading backslash", "\\\\evil.example"],
      ["a tab inside the slashes", "/\t/evil.example"],
      ["a javascript: URL", "javascript:alert(1)"],
      ["a path without a leading slash", "connect/consent"],
      ["a dot segment that collapses to //", "/.//evil.example"],
    ])("refuses %s with 400 invalid_return_to and stores no state", async (_name, returnTo) => {
      const statesBefore = await prisma.oAuthState.count({ where: { tenantId: t.tenantId } });
      const response = await request(app)
        .get("/v1/connections/google/start")
        .query({ return_to: returnTo })
        .set(as(t.tokens.viewer));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_return_to");
      expect(response.headers.location).toBeUndefined();
      expect(await prisma.oAuthState.count({ where: { tenantId: t.tenantId } })).toBe(statesBefore);
    });

    it("refuses a repeated return_to", async () => {
      const response = await request(app)
        .get("/v1/connections/google/start?return_to=/a&return_to=/b")
        .set(as(t.tokens.viewer));
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_return_to");
    });
  });

  describe("getGoogleAccessToken", () => {
    let connectionId: string;

    beforeAll(async () => {
      const response = await connect(t.tokens.reviewer, { sub: "google-sub-reviewer" });
      expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?connected=gmail`);
      connectionId = (
        await prisma.connection.findFirstOrThrow({
          where: { tenantId: t.tenantId, externalAccountId: "google-sub-reviewer" },
        })
      ).id;
    });

    it("refreshes once and serves later calls from the in-memory cache, at most 50 minutes", async () => {
      const refreshesBefore = fake.requestsTo("/token", "refresh_token").length;
      const first = await google.getGoogleAccessToken({ tenantId: t.tenantId, connectionId });
      const second = await google.getGoogleAccessToken({ tenantId: t.tenantId, connectionId });

      expect(second.accessToken).toBe(first.accessToken);
      expect(fake.requestsTo("/token", "refresh_token")).toHaveLength(refreshesBefore + 1);
      expect(first.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(50 * 60 * 1000);
    });

    it("refuses a connection id from another tenant", async () => {
      await expect(google.getGoogleAccessToken({ tenantId: "another-tenant", connectionId })).rejects.toMatchObject({
        code: "connection_not_found",
      });
    });

    it("marks the connection ERROR on invalid_grant and throws a typed error", async () => {
      const credential = await prisma.vaultedCredential.findUniqueOrThrow({
        where: { ownerType_ownerId: { ownerType: "connection", ownerId: connectionId } },
      });
      expect(credential).toBeDefined();
      // The user revoked the gateway's access in their Google account.
      const refreshToken = fake.refreshTokensIssued.at(-1)!;
      fake.rejectRefreshToken(refreshToken);

      const failure = google.getGoogleAccessToken({ tenantId: t.tenantId, connectionId });
      await expect(failure).rejects.toBeInstanceOf(google.GoogleConnectionError);
      await expect(failure).rejects.toMatchObject({ code: "invalid_grant" });

      const connection = await prisma.connection.findUniqueOrThrow({ where: { id: connectionId } });
      expect(connection.status).toBe("ERROR");
      expect(connection.lastError).toBe("invalid_grant: Token has been expired or revoked.");

      await expect(google.getGoogleAccessToken({ tenantId: t.tenantId, connectionId })).rejects.toMatchObject({
        code: "connection_inactive",
      });
    });
  });

  describe("DELETE /v1/dashboard/connections/:connectionId", () => {
    it("revokes the token at Google, deletes the vault credential and marks the row REVOKED", async () => {
      const response = await connect(t.tokens.viewer, { sub: "google-sub-viewer-delete" });
      expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?connected=gmail`);
      const connection = await prisma.connection.findFirstOrThrow({
        where: { tenantId: t.tenantId, externalAccountId: "google-sub-viewer-delete" },
      });
      const refreshToken = fake.refreshTokensIssued.at(-1)!;
      await google.getGoogleAccessToken({ tenantId: t.tenantId, connectionId: connection.id });

      const removed = await request(app).delete(`/v1/dashboard/connections/${connection.id}`).set(as(t.tokens.viewer));

      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ revoked: true, status: "REVOKED", upstream_revoked: true });
      expect(fake.revoked).toContain(refreshToken);
      expect(await prisma.vaultedCredential.count({ where: { ownerType: "connection", ownerId: connection.id } })).toBe(
        0,
      );
      expect((await prisma.connection.findUniqueOrThrow({ where: { id: connection.id } })).status).toBe("REVOKED");
      // The cached access token went with it.
      await expect(
        google.getGoogleAccessToken({ tenantId: t.tenantId, connectionId: connection.id }),
      ).rejects.toMatchObject({ code: "connection_inactive" });

      const again = await request(app).delete(`/v1/dashboard/connections/${connection.id}`).set(as(t.tokens.viewer));
      expect(again.body).toEqual({ revoked: false, status: "REVOKED" });

      const revoked = await prisma.decisionLog.findMany({
        where: {
          tenantId: t.tenantId,
          kind: "connection.revoked",
          payload: { path: ["connectionId"], equals: connection.id },
        },
      });
      expect(revoked.map((entry) => entry.payload)).toEqual([
        {
          connectionId: connection.id,
          connectorId: "google",
          ownerUserId: t.userIds.viewer,
          revokedByUserId: t.userIds.viewer,
        },
      ]);
    });

    it("rejects a cookie session without the CSRF token and leaves the connection alone", async () => {
      const connection = await prisma.connection.findFirstOrThrow({
        where: { tenantId: t.tenantId, externalAccountId: "google-sub-admin" },
      });
      const response = await request(app)
        .delete(`/v1/dashboard/connections/${connection.id}`)
        .set("Cookie", `gp_session=${t.tokens.admin}; gp_csrf=expected`);

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("csrf_failed");
      expect((await prisma.connection.findUniqueOrThrow({ where: { id: connection.id } })).status).toBe("ACTIVE");
    });

    it("lists connections without secrets", async () => {
      const response = await request(app).get("/v1/dashboard/connections").set(as(t.tokens.viewer));
      expect(response.status).toBe(200);
      const body = JSON.stringify(response.body);
      expect(body).toContain("admin.mailbox@gmail.example.test");
      for (const secret of fake.issuedSecrets) {
        expect(body).not.toContain(secret);
      }
    });
  });

  it("deleting a Connection row deletes its vault credential (database trigger)", async () => {
    const connection = await prisma.connection.findFirstOrThrow({
      where: { tenantId: t.tenantId, externalAccountId: "google-sub-admin" },
    });
    expect(await prisma.vaultedCredential.count({ where: { ownerType: "connection", ownerId: connection.id } })).toBe(
      1,
    );

    await prisma.connection.delete({ where: { id: connection.id } });

    expect(await prisma.vaultedCredential.count({ where: { ownerType: "connection", ownerId: connection.id } })).toBe(
      0,
    );
  });

  // Runs last: everything above went through the logger at trace level.
  it("never writes a token, authorization code or PKCE verifier to the logs", () => {
    const output = logLines.join("");
    expect(output).toContain("Google connection stored");
    expect(output).toContain("/v1/connections/google/callback");

    const verifiers = fake.requestsTo("/token", "authorization_code").map((r) => r.params.code_verifier);
    const secrets = [...fake.issuedSecrets, ...verifiers, CLIENT_SECRET];
    expect(secrets.length).toBeGreaterThan(10);
    for (const secret of secrets) {
      expect(output).not.toContain(secret);
    }
  });
});
