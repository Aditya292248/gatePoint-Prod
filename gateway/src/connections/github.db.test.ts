// "Connect GitHub" end to end against a real Postgres and a local HTTP fake of GitHub's OAuth and
// API endpoints (test/fakeGitHub.ts). No module is mocked: the gateway's own fetch calls reach the
// fake through GITHUB_WEB_URL and GITHUB_API_URL.
//
// Negative cases: a state from another browser (no cookie, or another flow's cookie), another
// user's state, a forged, reused or expired state, access_denied, an install that still needs an
// owner's approval, and a token without a refresh token each store nothing; a rejected refresh
// token marks the connection ERROR.
import { createHash, randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { EXPIRED_STATE_GRACE_MS } from "../lib/stateSweep";
import { ROOT_TOKEN, cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";
import { FakeGitHub, type FakeGitHubUser } from "../test/fakeGitHub";

const APP_ID = "123456";
const CLIENT_ID = "Iv23liTestClientId";
const CLIENT_SECRET = "test-github-client-secret";
const SLUG = "gatepoint-test";
const REDIRECT_URI = "http://localhost:3000/v1/connections/github/callback";
const WEB_APP_URL = "http://web.test";
const COOKIE = "gp_github_oauth";
const PERMISSIONS = { contents: "write", issues: "write", metadata: "read", pull_requests: "read" };
const SCOPES = [
  "contents:read",
  "contents:write",
  "issues:read",
  "issues:write",
  "metadata:read",
  "pull_requests:read",
];

const fake = new FakeGitHub(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
await fake.listen();

process.env.CONNECTOR_MODE = "real";
process.env.GITHUB_APP_ID = APP_ID;
process.env.GITHUB_APP_CLIENT_ID = CLIENT_ID;
process.env.GITHUB_APP_CLIENT_SECRET = CLIENT_SECRET;
process.env.GITHUB_APP_SLUG = SLUG;
process.env.GITHUB_REDIRECT_URI = REDIRECT_URI;
process.env.GITHUB_WEB_URL = fake.baseUrl;
process.env.GITHUB_API_URL = fake.baseUrl;
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

// Every log line the app and the connection code write, at the most verbose level.
const logLines: string[] = [];
const { createLogger } = await import("../lib/logger");
const testLogger = createLogger({ level: "trace", destination: { write: (line: string) => logLines.push(line) } });

const { createApp } = await import("../app");
const github = await import("./github");
const { connectAvailable } = await import("./providers");
const { githubUpstreamFailure, realGitHubClientFactory } = await import("../pipeline/connectors/github");

let nextUserId = 1000;
const newUser = (login = `octo-${randomBytes(3).toString("hex")}`): FakeGitHubUser => ({ id: nextUserId++, login });

describe.skipIf(!databaseUrl)("GitHub connections (real database, fake GitHub)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  /** Every state the gateway issued, so the log check can look for them. */
  const states: string[] = [];

  const as = (token: string) => ({ "X-Root-Admin-Token": token });

  beforeAll(async () => {
    app = createApp({ logger: testLogger });
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "github");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
    await fake.close();
  });

  beforeEach(() => {
    github.clearGitHubAccessTokenCache();
    fake.accessTokenLifetimeSec = 28_800;
  });

  /** The state cookie a response set, as a Cookie header value. */
  function cookieFrom(response: request.Response): string {
    const header = ([] as string[]).concat(response.headers["set-cookie"] ?? []);
    const set = header.find((line) => line.startsWith(`${COOKIE}=`) && !line.startsWith(`${COOKIE}=;`));
    expect(set, `no ${COOKIE} cookie in ${JSON.stringify(header)}`).toBeDefined();
    return set!.split(";")[0];
  }

  interface Started {
    url: URL;
    state: string;
    cookie: string;
    setCookie: string;
  }

  async function start(token: string, query: Record<string, string> = {}): Promise<Started> {
    const response = await request(app).get("/v1/connections/github/start").query(query).set(as(token));
    expect(response.status, JSON.stringify(response.body)).toBe(302);
    const url = new URL(response.headers.location);
    const state = url.searchParams.get("state")!;
    states.push(state);
    const setCookie = ([] as string[]).concat(response.headers["set-cookie"] ?? []).join("\n");
    return { url, state, cookie: cookieFrom(response), setCookie };
  }

  function callback(token: string, params: Record<string, string>, cookie?: string) {
    const req = request(app).get("/v1/connections/github/callback").query(params).set(as(token));
    return cookie ? req.set("Cookie", cookie) : req;
  }

  /** GitHub's authorize page approved for `user`: the code for the authorize step's PKCE challenge. */
  const approve = (started: Started, user: FakeGitHubUser) =>
    fake.issueCode({ user, codeChallenge: started.url.searchParams.get("code_challenge") });

  /** The full flow for a user who already installed the app. Returns the callback response. */
  async function connect(token: string, user: FakeGitHubUser) {
    if (!(await hasInstallation(user))) fake.install(user.id, { id: user.id * 10, permissions: PERMISSIONS });
    const started = await start(token);
    return callback(token, { code: approve(started, user), state: started.state }, started.cookie);
  }

  const installed = new Set<number>();
  async function hasInstallation(user: FakeGitHubUser) {
    const had = installed.has(user.id);
    installed.add(user.id);
    return had;
  }

  const connectedRedirect = `${WEB_APP_URL}/connections?connected=github`;
  const errorRedirect = (code: string) => `${WEB_APP_URL}/connections?error=${code}&connector=github`;

  async function tenantRows() {
    const [connections, credentials] = await Promise.all([
      prisma.connection.findMany({ where: { tenantId: t.tenantId }, orderBy: { createdAt: "asc" } }),
      prisma.vaultedCredential.findMany({ where: { tenantId: t.tenantId } }),
    ]);
    return { connections, credentials };
  }

  async function expectNoNewRows(before: Awaited<ReturnType<typeof tenantRows>>) {
    const after = await tenantRows();
    expect(after.connections.map((c) => [c.id, c.status])).toEqual(before.connections.map((c) => [c.id, c.status]));
    expect(after.credentials.map((c) => c.id)).toEqual(before.credentials.map((c) => c.id));
  }

  const connectionOf = (user: FakeGitHubUser) =>
    prisma.connection.findFirstOrThrow({
      where: { tenantId: t.tenantId, connectorId: "github", externalAccountId: String(user.id) },
    });

  it("is available to connect with the app and a vault key configured", () => {
    expect(connectAvailable("github")).toBe(true);
  });

  describe("GET /v1/connections/github/start", () => {
    it("redirects to GitHub's authorize page with PKCE and binds the state to the user and the browser", async () => {
      const started = await start(t.tokens.viewer, { return_to: "/connect/consent?request=abc" });
      const params = Object.fromEntries(started.url.searchParams);

      expect(`${started.url.origin}${started.url.pathname}`).toBe(`${fake.baseUrl}/login/oauth/authorize`);
      expect(params).toMatchObject({ client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, code_challenge_method: "S256" });
      expect(params.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(params).not.toHaveProperty("scope");

      // The state cookie: HttpOnly, only sent to the callback, the same value as the state.
      expect(started.cookie).toBe(`${COOKIE}=${started.state}`);
      expect(started.setCookie).toMatch(/HttpOnly/i);
      expect(started.setCookie).toContain("Path=/v1/connections/github/callback");

      const stateHash = createHash("sha256").update(started.state).digest("hex");
      const row = await prisma.oAuthState.findUniqueOrThrow({ where: { stateHash } });
      expect([row.tenantId, row.userId, row.connectorId, row.returnPath]).toEqual([
        t.tenantId,
        t.userIds.viewer,
        "github",
        "/connect/consent?request=abc",
      ]);
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(10 * 60 * 1000);
    });

    it("refuses the root token and personal access tokens, and requires a session", async () => {
      const pat = await request(app).get("/v1/connections/github/start").set(as(t.tokens.pat));
      const root = await request(app)
        .get("/v1/connections/github/start")
        .set({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId });
      const anonymous = await request(app).get("/v1/connections/github/start");
      expect([pat.status, root.status, anonymous.status]).toEqual([403, 403, 401]);
      expect(pat.headers.location).toBeUndefined();
    });

    it("refuses a return_to outside the web app", async () => {
      const response = await request(app)
        .get("/v1/connections/github/start")
        .query({ return_to: "https://evil.example/x" })
        .set(as(t.tokens.viewer));
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_return_to");
    });
  });

  describe("GET /v1/connections/github/callback", () => {
    it("stores the Connection and an encrypted vault row, and no plaintext token in any column", async () => {
      const user = newUser("octo-admin");
      fake.install(user.id, { id: 77, permissions: PERMISSIONS });
      installed.add(user.id);
      const started = await start(t.tokens.admin);
      const code = approve(started, user);

      const response = await callback(t.tokens.admin, { code, state: started.state }, started.cookie);

      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(connectedRedirect);
      // The state cookie is cleared.
      expect(([] as string[]).concat(response.headers["set-cookie"] ?? []).join("\n")).toMatch(
        new RegExp(`${COOKIE}=;`),
      );

      const connection = await connectionOf(user);
      expect(connection).toMatchObject({
        userId: t.userIds.admin,
        connectorId: "github",
        externalEmail: "octo-admin",
        status: "ACTIVE",
        lastError: null,
      });
      expect(connection.grantedScopes).toEqual(SCOPES);
      const credential = await prisma.vaultedCredential.findUniqueOrThrow({
        where: { ownerType_ownerId: { ownerType: "connection", ownerId: connection.id } },
      });
      expect(credential.tenantId).toBe(t.tenantId);

      // The code was exchanged once, with the verifier for this state's challenge and the client secret.
      const exchanges = fake.requestsTo("/login/oauth/access_token").filter((r) => r.params.code === code);
      expect(exchanges).toHaveLength(1);
      expect(exchanges[0].params).toMatchObject({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
      expect(createHash("sha256").update(exchanges[0].params.code_verifier).digest("base64url")).toBe(
        started.url.searchParams.get("code_challenge"),
      );

      const added = await prisma.decisionLog.findMany({
        where: {
          tenantId: t.tenantId,
          kind: "connection.added",
          payload: { path: ["connectionId"], equals: connection.id },
        },
      });
      expect(added.map((entry) => entry.payload)).toEqual([
        {
          connectionId: connection.id,
          connectorId: "github",
          ownerUserId: t.userIds.admin,
          grantedScopes: SCOPES,
          reconnected: false,
        },
      ]);

      // Scan every column of every table for the tokens GitHub issued (as text and as hex).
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
      expect(everything).toContain(connection.id);
      const tokens = fake.issuedSecrets.filter((s) => s.startsWith("ghu_") || s.startsWith("ghr_"));
      expect(tokens.length).toBeGreaterThanOrEqual(2);
      for (const secret of tokens) {
        expect(everything).not.toContain(secret);
        expect(everything).not.toContain(Buffer.from(secret).toString("hex"));
      }
      expect(await prisma.oAuthState.count({ where: { userId: t.userIds.admin } })).toBe(0);
    });

    it("sends a user without the app installed on to the install page, then connects after setup_action=install", async () => {
      const user = newUser("octo-new");
      installed.add(user.id);
      const before = await tenantRows();
      const started = await start(t.tokens.reviewer, { return_to: "/onboarding" });

      // Authorized, but the app is on no account yet: on to the install page, nothing stored.
      const first = await callback(
        t.tokens.reviewer,
        { code: approve(started, user), state: started.state },
        started.cookie,
      );
      expect(first.status).toBe(302);
      const installUrl = new URL(first.headers.location);
      expect(`${installUrl.origin}${installUrl.pathname}`).toBe(`${fake.baseUrl}/apps/${SLUG}/installations/new`);
      const installState = installUrl.searchParams.get("state")!;
      states.push(installState);
      expect(installState).not.toBe(started.state);
      expect(cookieFrom(first)).toBe(`${COOKIE}=${installState}`);
      await expectNoNewRows(before);

      // The user installs it on the repositories they pick; GitHub comes back with a new code
      // (no PKCE on the install page) and setup_action=install.
      fake.install(user.id, { id: 4242, permissions: PERMISSIONS });
      const code = fake.issueCode({ user, codeChallenge: null });
      const second = await callback(
        t.tokens.reviewer,
        { code, state: installState, installation_id: "4242", setup_action: "install" },
        `${COOKIE}=${installState}`,
      );

      expect(second.headers.location).toBe(`${WEB_APP_URL}/onboarding?connected=github`);
      const exchange = fake.requestsTo("/login/oauth/access_token").find((r) => r.params.code === code)!;
      expect(exchange.params).not.toHaveProperty("code_verifier");
      expect((await connectionOf(user)).userId).toBe(t.userIds.reviewer);
    });

    it("stops with app_not_installed when the install step still finds no installation", async () => {
      const user = newUser();
      installed.add(user.id);
      const started = await start(t.tokens.viewer);
      const first = await callback(
        t.tokens.viewer,
        { code: approve(started, user), state: started.state },
        started.cookie,
      );
      const installState = new URL(first.headers.location).searchParams.get("state")!;
      states.push(installState);
      const before = await tenantRows();

      const second = await callback(
        t.tokens.viewer,
        { code: fake.issueCode({ user, codeChallenge: null }), state: installState, setup_action: "install" },
        `${COOKIE}=${installState}`,
      );
      expect(second.headers.location).toBe(errorRedirect("app_not_installed"));
      await expectNoNewRows(before);
    });

    // The negative case: the connect was started in one browser and the callback arrives in another
    // (an attacker's link, or a copied URL). Even with the right user signed in, nothing is stored and
    // the code is never exchanged.
    it("refuses a state from another browser: no cookie, or another flow's cookie, stores nothing", async () => {
      const user = newUser("octo-victim");
      fake.install(user.id, { id: 99, permissions: PERMISSIONS });
      installed.add(user.id);
      const before = await tenantRows();
      const exchangesBefore = fake.requestsTo("/login/oauth/access_token").length;

      const started = await start(t.tokens.viewer);
      const withoutCookie = await callback(t.tokens.viewer, { code: approve(started, user), state: started.state });
      expect(withoutCookie.headers.location).toBe(errorRedirect("invalid_state"));

      // A second flow of the same user, completed with the first flow's cookie.
      const other = await start(t.tokens.viewer);
      const third = await start(t.tokens.viewer);
      const crossed = await callback(t.tokens.viewer, { code: approve(other, user), state: other.state }, third.cookie);
      expect(crossed.headers.location).toBe(errorRedirect("invalid_state"));

      expect(fake.requestsTo("/login/oauth/access_token")).toHaveLength(exchangesBefore);
      await expectNoNewRows(before);
      // Both states were used up by the failed attempts: the right cookie cannot complete them later.
      const late = await callback(t.tokens.viewer, { code: approve(other, user), state: other.state }, other.cookie);
      expect(late.headers.location).toBe(errorRedirect("invalid_state"));
      await expectNoNewRows(before);
    });

    it("refuses another user's state, even with that user's cookie", async () => {
      const user = newUser();
      const before = await tenantRows();
      const started = await start(t.tokens.admin);
      const response = await callback(
        t.tokens.viewer,
        { code: approve(started, user), state: started.state },
        started.cookie,
      );
      expect(response.headers.location).toBe(errorRedirect("invalid_state"));
      await expectNoNewRows(before);
    });

    it("refuses a forged, a missing and a reused state without reaching GitHub", async () => {
      const before = await tenantRows();
      const exchangesBefore = fake.requestsTo("/login/oauth/access_token").length;
      const forged = randomBytes(32).toString("base64url");

      const forgedResponse = await callback(
        t.tokens.viewer,
        { code: "fake-gh-code-x", state: forged },
        `${COOKIE}=${forged}`,
      );
      const missing = await callback(t.tokens.viewer, { code: "fake-gh-code-x" });
      const started = await start(t.tokens.viewer);
      const denied = await callback(t.tokens.viewer, { error: "access_denied", state: started.state }, started.cookie);
      const replay = await callback(
        t.tokens.viewer,
        { code: approve(started, newUser()), state: started.state },
        started.cookie,
      );

      expect(forgedResponse.headers.location).toBe(errorRedirect("invalid_state"));
      expect(missing.headers.location).toBe(errorRedirect("invalid_state"));
      expect(denied.headers.location).toBe(errorRedirect("access_denied"));
      expect(replay.headers.location).toBe(errorRedirect("invalid_state"));
      expect(fake.requestsTo("/login/oauth/access_token")).toHaveLength(exchangesBefore);
      await expectNoNewRows(before);
    });

    it("refuses an expired state", async () => {
      const started = await start(t.tokens.viewer);
      const before = await tenantRows();
      const exchangesBefore = fake.requestsTo("/login/oauth/access_token").length;
      const code = approve(started, newUser());

      // Move only this process's clock past the TTL: a row expired in the database could be swept
      // by another test file's /start meanwhile, which would answer invalid_state instead.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + github.GITHUB_STATE_TTL_MS + 1000 });
      let response: Awaited<ReturnType<typeof callback>>;
      try {
        response = await callback(t.tokens.viewer, { code, state: started.state }, started.cookie);
      } finally {
        vi.useRealTimers();
      }
      expect(response.headers.location).toBe(errorRedirect("state_expired"));
      expect(fake.requestsTo("/login/oauth/access_token")).toHaveLength(exchangesBefore);
      await expectNoNewRows(before);
    });

    it("a just-expired state survives another user's start and still answers state_expired", async () => {
      const started = await start(t.tokens.viewer);
      await prisma.oAuthState.update({
        where: { stateHash: createHash("sha256").update(started.state).digest("hex") },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const abandoned = await prisma.oAuthState.create({
        data: {
          stateHash: randomBytes(32).toString("hex"),
          tenantId: t.tenantId,
          userId: t.userIds.viewer,
          connectorId: "github",
          codeVerifier: "abandoned",
          expiresAt: new Date(Date.now() - EXPIRED_STATE_GRACE_MS - 1000),
        },
      });

      // The worst interleaving of a concurrent connect start: its sweep runs before this callback.
      await start(t.tokens.admin);
      const response = await callback(
        t.tokens.viewer,
        { code: approve(started, newUser()), state: started.state },
        started.cookie,
      );

      expect(response.headers.location).toBe(errorRedirect("state_expired"));
      // The sweep still deletes rows expired for longer than the grace.
      expect(await prisma.oAuthState.count({ where: { stateHash: abandoned.stateHash } })).toBe(0);
    });

    it("access_denied returns to the stored return path and stores nothing", async () => {
      const before = await tenantRows();
      const started = await start(t.tokens.viewer, { return_to: "/onboarding" });
      const response = await callback(
        t.tokens.viewer,
        {
          error: "access_denied",
          error_description: "The user has denied your application access.",
          state: started.state,
        },
        started.cookie,
      );
      expect(response.headers.location).toBe(`${WEB_APP_URL}/onboarding?error=access_denied&connector=github`);
      await expectNoNewRows(before);
    });

    it("an install that waits for an organization owner (setup_action=request) stores nothing", async () => {
      const before = await tenantRows();
      const started = await start(t.tokens.viewer);
      const response = await callback(
        t.tokens.viewer,
        { state: started.state, setup_action: "request" },
        started.cookie,
      );
      expect(response.headers.location).toBe(errorRedirect("install_requested"));
      await expectNoNewRows(before);
    });

    it("refuses a token without a refresh token (token expiry turned off for the app)", async () => {
      const user = newUser();
      fake.install(user.id, { id: 5, permissions: PERMISSIONS });
      const before = await tenantRows();
      const started = await start(t.tokens.viewer);
      const code = fake.issueCode({
        user,
        codeChallenge: started.url.searchParams.get("code_challenge"),
        nonExpiring: true,
      });
      const response = await callback(t.tokens.viewer, { code, state: started.state }, started.cookie);
      expect(response.headers.location).toBe(errorRedirect("no_refresh_token"));
      await expectNoNewRows(before);
    });

    it("a repository change on GitHub (setup_action=update, no state) just returns to Connections", async () => {
      const before = await tenantRows();
      const response = await callback(t.tokens.viewer, { installation_id: "77", setup_action: "update" });
      expect(response.headers.location).toBe(`${WEB_APP_URL}/connections`);
      await expectNoNewRows(before);
    });

    it("reconnecting the same GitHub account updates the row and replaces the vaulted tokens", async () => {
      const user = newUser();
      expect((await connect(t.tokens.viewer, user)).headers.location).toBe(connectedRedirect);
      const existing = await connectionOf(user);
      const oldCredential = await prisma.vaultedCredential.findFirstOrThrow({ where: { ownerId: existing.id } });

      expect((await connect(t.tokens.viewer, user)).headers.location).toBe(connectedRedirect);
      const rows = await prisma.connection.findMany({ where: { externalAccountId: String(user.id) } });
      expect(rows.map((row) => row.id)).toEqual([existing.id]);
      const newCredential = await prisma.vaultedCredential.findFirstOrThrow({ where: { ownerId: existing.id } });
      expect(Buffer.from(newCredential.ciphertext).equals(Buffer.from(oldCredential.ciphertext))).toBe(false);
    });
  });

  describe("getGitHubAccessToken", () => {
    it("uses the vaulted token while it is fresh, without calling GitHub", async () => {
      const user = newUser();
      await connect(t.tokens.viewer, user);
      const connection = await connectionOf(user);
      const refreshesBefore = fake.requestsTo("/login/oauth/access_token", "refresh_token").length;

      const token = await github.getGitHubAccessToken({ tenantId: t.tenantId, connectionId: connection.id });
      expect(fake.isLiveAccessToken(token.accessToken)).toBe(true);
      expect(fake.requestsTo("/login/oauth/access_token", "refresh_token")).toHaveLength(refreshesBefore);
      // Another tenant cannot use it.
      await expect(
        github.getGitHubAccessToken({ tenantId: "some-other-tenant", connectionId: connection.id }),
      ).rejects.toMatchObject({ code: "connection_not_found" });
    });

    it("refreshes an expired token once, vaults the rotated refresh token and caches the new access token", async () => {
      fake.accessTokenLifetimeSec = 60; // inside the expiry margin: stale as soon as it is issued
      const user = newUser();
      await connect(t.tokens.viewer, user);
      const connection = await connectionOf(user);
      const firstRefresh = fake.issuedSecrets.filter((s) => s.startsWith("ghr_")).at(-1)!;
      fake.accessTokenLifetimeSec = 28_800;

      const [a, b] = await Promise.all([
        github.getGitHubAccessToken({ tenantId: t.tenantId, connectionId: connection.id }),
        github.getGitHubAccessToken({ tenantId: t.tenantId, connectionId: connection.id }),
      ]);
      expect(a.accessToken).toBe(b.accessToken);
      const refreshes = fake.requestsTo("/login/oauth/access_token", "refresh_token");
      expect(refreshes.filter((r) => r.params.refresh_token === firstRefresh)).toHaveLength(1);
      expect(fake.isLiveRefreshToken(firstRefresh)).toBe(false);

      // A fresh process (empty cache) reads the rotated pair from the vault, with no new refresh.
      github.clearGitHubAccessTokenCache();
      const count = fake.requestsTo("/login/oauth/access_token", "refresh_token").length;
      const again = await github.getGitHubAccessToken({ tenantId: t.tenantId, connectionId: connection.id });
      expect(again.accessToken).toBe(a.accessToken);
      expect(fake.requestsTo("/login/oauth/access_token", "refresh_token")).toHaveLength(count);
    });

    it("the real client refreshes once when GitHub answers 401 to an unexpired token, then retries", async () => {
      const user = newUser();
      await connect(t.tokens.viewer, user);
      const connection = await connectionOf(user);
      const ref = { tenantId: t.tenantId, connectionId: connection.id };
      const revoked = (await github.getGitHubAccessToken(ref)).accessToken;
      // GitHub stops accepting the token before it expires; the vault still says it is fresh.
      fake.rejectAccessToken(revoked);
      const refreshesBefore = fake.requestsTo("/login/oauth/access_token", "refresh_token").length;

      const repo = await realGitHubClientFactory()(ref, testLogger).getRepo({ owner: "acme", repo: "web" });

      expect(repo).toMatchObject({ fullName: "acme/web", defaultBranch: "main" });
      expect(fake.requestsTo("/login/oauth/access_token", "refresh_token")).toHaveLength(refreshesBefore + 1);
      const calls = fake.requests.filter((r) => r.path === "/repos/acme/web").map((r) => r.authorization);
      expect(calls).toEqual([`Bearer ${revoked}`, expect.not.stringContaining(revoked)]);
      // The new token is the cached one now.
      expect((await github.getGitHubAccessToken(ref)).accessToken).not.toBe(revoked);
    });

    it("the real client gives up after one retry, as connection_required", async () => {
      const user = newUser();
      await connect(t.tokens.viewer, user);
      const connection = await connectionOf(user);
      const ref = { tenantId: t.tenantId, connectionId: connection.id };
      const client = realGitHubClientFactory()(ref, testLogger);
      const before = fake.requests.filter((r) => r.path === "/repos/acme/web").length;
      // Every token is refused, the refreshed one too.
      fake.refuseRepoReads = true;
      try {
        const error = await client.getRepo({ owner: "acme", repo: "web" }).catch((caught: unknown) => caught);
        expect(githubUpstreamFailure(error)).toMatchObject({ code: "connection_required" });
        expect(fake.requests.filter((r) => r.path === "/repos/acme/web")).toHaveLength(before + 2);
      } finally {
        fake.refuseRepoReads = false;
      }
    });

    it("marks the connection ERROR when GitHub rejects the refresh token", async () => {
      fake.accessTokenLifetimeSec = 60;
      const user = newUser();
      await connect(t.tokens.viewer, user);
      const connection = await connectionOf(user);
      fake.rejectRefreshToken(fake.issuedSecrets.filter((s) => s.startsWith("ghr_")).at(-1)!);

      await expect(
        github.getGitHubAccessToken({ tenantId: t.tenantId, connectionId: connection.id }),
      ).rejects.toMatchObject({ code: "bad_refresh_token" });
      expect(await prisma.connection.findUniqueOrThrow({ where: { id: connection.id } })).toMatchObject({
        status: "ERROR",
        lastError: "bad_refresh_token",
      });
      await expect(
        github.getGitHubAccessToken({ tenantId: t.tenantId, connectionId: connection.id }),
      ).rejects.toMatchObject({ code: "connection_inactive" });

      // Reconnecting brings it back.
      expect((await connect(t.tokens.viewer, user)).headers.location).toBe(connectedRedirect);
      expect((await connectionOf(user)).status).toBe("ACTIVE");
    });
  });

  describe("DELETE /v1/dashboard/connections/:connectionId", () => {
    it("deletes the grant at GitHub, deletes the vaulted tokens and marks the row REVOKED", async () => {
      const user = newUser();
      await connect(t.tokens.viewer, user);
      const connection = await connectionOf(user);
      const { accessToken } = await github.getGitHubAccessToken({ tenantId: t.tenantId, connectionId: connection.id });

      const removed = await request(app).delete(`/v1/dashboard/connections/${connection.id}`).set(as(t.tokens.viewer));

      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ revoked: true, status: "REVOKED", upstream_revoked: true });
      expect(fake.revokedGrants).toContain(user.id);
      expect(fake.isLiveAccessToken(accessToken)).toBe(false);
      const grantCall = fake.requests.filter((r) => r.method === "DELETE").at(-1)!;
      expect(grantCall.path).toBe(`/applications/${CLIENT_ID}/grant`);
      expect(grantCall.params).toEqual({ access_token: accessToken });
      expect(await prisma.vaultedCredential.count({ where: { ownerType: "connection", ownerId: connection.id } })).toBe(
        0,
      );
      expect((await prisma.connection.findUniqueOrThrow({ where: { id: connection.id } })).status).toBe("REVOKED");
      await expect(
        github.getGitHubAccessToken({ tenantId: t.tenantId, connectionId: connection.id }),
      ).rejects.toMatchObject({ code: "connection_inactive" });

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
          connectorId: "github",
          ownerUserId: t.userIds.viewer,
          revokedByUserId: t.userIds.viewer,
        },
      ]);
    });

    it("refreshes an expired access token first, so the grant can still be deleted", async () => {
      fake.accessTokenLifetimeSec = 60;
      const user = newUser();
      await connect(t.tokens.viewer, user);
      const connection = await connectionOf(user);

      const removed = await request(app).delete(`/v1/dashboard/connections/${connection.id}`).set(as(t.tokens.viewer));
      expect(removed.body).toEqual({ revoked: true, status: "REVOKED", upstream_revoked: true });
      expect(fake.revokedGrants).toContain(user.id);
    });

    it("still deletes the vaulted tokens when GitHub refuses (the user already revoked the app)", async () => {
      fake.accessTokenLifetimeSec = 60;
      const user = newUser();
      await connect(t.tokens.viewer, user);
      const connection = await connectionOf(user);
      fake.rejectRefreshToken(fake.issuedSecrets.filter((s) => s.startsWith("ghr_")).at(-1)!);

      const removed = await request(app).delete(`/v1/dashboard/connections/${connection.id}`).set(as(t.tokens.viewer));
      expect(removed.body).toEqual({ revoked: true, status: "REVOKED", upstream_revoked: false });
      expect(await prisma.vaultedCredential.count({ where: { ownerType: "connection", ownerId: connection.id } })).toBe(
        0,
      );
    });

    it("lists GitHub connections by login, without secrets", async () => {
      const response = await request(app).get("/v1/dashboard/connections").set(as(t.tokens.viewer));
      expect(response.status).toBe(200);
      const body = JSON.stringify(response.body);
      expect(body).toContain('"external_email":"octo-admin"');
      for (const secret of fake.issuedSecrets) expect(body).not.toContain(secret);
    });
  });

  // Runs last: everything above went through the logger at trace level.
  it("never writes a token, code, state, PKCE verifier or the client secret to the logs", () => {
    const output = logLines.join("");
    expect(output).toContain("GitHub connection stored");
    expect(output).toContain("/v1/connections/github/callback");

    const verifiers = fake
      .requestsTo("/login/oauth/access_token")
      .map((r) => r.params.code_verifier)
      .filter(Boolean);
    const secrets = [...fake.issuedSecrets, ...states, ...verifiers, CLIENT_SECRET];
    expect(secrets.length).toBeGreaterThan(20);
    for (const secret of secrets) {
      expect(output).not.toContain(secret);
    }
  });
});
