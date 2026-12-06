// "Sign in with Google" end to end against a real Postgres and a local HTTP fake of Google's
// token and JWKS endpoints (test/fakeGoogle.ts, which signs id_tokens with RS256). No module is
// mocked: the gateway's own fetch calls reach the fake through the GOOGLE_*_URL settings.
//
// Negative cases: an unverified email matching an existing user neither links nor signs in to
// that account (nor creates one); a verified email matching a password account is refused too
// (signup does not verify emails, so linking could hand over an account someone else holds the
// password to); a replayed state, a state from another browser (cookie mismatch or missing), an
// expired state, a wrong nonce, a forged signature and a foreign audience each create no session;
// a forged callback does not cancel the real attempt; an unsafe return_to is refused before
// anything is stored, and a return_to on the callback's own query is ignored.
import { createHash, randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EXPIRED_STATE_GRACE_MS } from "../lib/stateSweep";
import { cleanupTenants, useTestDatabase } from "../test/db";
import { FakeGoogle, type IssueCodeOptions } from "../test/fakeGoogle";

const CLIENT_ID = "signin-client.apps.googleusercontent.com";
const CLIENT_SECRET = "signin-client-secret";
const SIGNIN_REDIRECT_URI = "http://localhost:3000/v1/portal/google/callback";
const WEB_APP_URL = "http://web.test";
const CONSENT_PATH = "/connect/consent?request=req-42";

const fake = new FakeGoogle(CLIENT_ID, CLIENT_SECRET, SIGNIN_REDIRECT_URI);
await fake.listen();

process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
process.env.GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
process.env.GOOGLE_SIGNIN_REDIRECT_URI = SIGNIN_REDIRECT_URI;
process.env.GOOGLE_AUTH_URL = `${fake.baseUrl}/auth`;
process.env.GOOGLE_TOKEN_URL = `${fake.baseUrl}/token`;
process.env.GOOGLE_JWKS_URL = `${fake.baseUrl}/certs`;
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.CONNECTOR_MODE = "real";
// Each sign-in here is two requests to the rate-limited /v1/portal/google/*.
process.env.RATE_LIMIT_PORTAL_AUTH_PER_MIN = "1000";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");

const BINDING_COOKIE = "gp_google_signin";

function cookiesOf(response: request.Response): string[] {
  return ([] as string[]).concat(response.headers["set-cookie"] ?? []);
}

function cookieValue(response: request.Response, name: string): string | undefined {
  const cookie = cookiesOf(response).find((value) => value.startsWith(`${name}=`));
  const value = cookie?.split(";")[0].slice(name.length + 1);
  return value ? decodeURIComponent(value) : undefined;
}

describe.skipIf(!databaseUrl)("Sign in with Google (real database, fake Google)", () => {
  let app: Express;
  let prisma: PrismaClient;
  const suffix = randomBytes(4).toString("hex");
  const tenantIds: string[] = [];
  const createdSubs: string[] = [];

  beforeAll(async () => {
    app = createApp();
    ({ prisma } = await import("../prisma"));
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.portalUser.findMany({
        where: { OR: [{ googleSub: { in: createdSubs } }, { email: { endsWith: `-${suffix}@example.test` } }] },
        include: { memberships: true },
      });
      tenantIds.push(...users.flatMap((user) => user.memberships.map((m) => m.tenantId)));
      await cleanupTenants(prisma, [...new Set(tenantIds)]);
      await prisma.portalUser.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
      await prisma.$disconnect();
    }
    await fake.close();
  });

  const newSub = () => {
    const sub = `google-sub-${randomBytes(6).toString("hex")}`;
    createdSubs.push(sub);
    return sub;
  };
  const newEmail = (label: string) => `${label}-${randomBytes(3).toString("hex")}-${suffix}@example.test`;

  interface Started {
    authUrl: URL;
    state: string;
    nonce: string;
    /** The binding cookie /start set, as a Cookie header. */
    cookie: string;
  }

  async function start(query: Record<string, string> = {}): Promise<Started> {
    const response = await request(app).get("/v1/portal/google/start").query(query);
    expect(response.status, JSON.stringify(response.body)).toBe(302);
    const authUrl = new URL(response.headers.location);
    const state = authUrl.searchParams.get("state")!;
    expect(cookieValue(response, BINDING_COOKIE)).toBe(state);
    return { authUrl, state, nonce: authUrl.searchParams.get("nonce")!, cookie: `${BINDING_COOKIE}=${state}` };
  }

  /** Google's consent screen: an authorization code for this account, echoing the request's nonce. */
  function consent(started: Started, options: Partial<IssueCodeOptions> = {}): string {
    return fake.issueCode({
      codeChallenge: started.authUrl.searchParams.get("code_challenge")!,
      nonce: started.nonce,
      sub: newSub(),
      email: newEmail("someone"),
      scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile",
      ...options,
    });
  }

  function callback(params: Record<string, string>, cookie?: string) {
    const req = request(app).get("/v1/portal/google/callback").query(params);
    return cookie ? req.set("Cookie", cookie) : req;
  }

  async function signIn(options: Partial<IssueCodeOptions> = {}, startQuery: Record<string, string> = {}) {
    const started = await start(startQuery);
    const code = consent(started, options);
    return callback({ code, state: started.state }, started.cookie);
  }

  /** Asserts the response is a refusal: no session cookies, and a redirect to the sign-in page. */
  function expectRefused(response: request.Response, code: string, returnTo?: string) {
    expect(response.status).toBe(302);
    expect(cookieValue(response, "gp_session")).toBeUndefined();
    expect(cookieValue(response, "gp_csrf")).toBeUndefined();
    const location = new URL(response.headers.location);
    expect(`${location.origin}${location.pathname}`).toBe(`${WEB_APP_URL}/dashboard`);
    expect(location.searchParams.get("google_error")).toBe(code);
    expect(location.searchParams.get("returnTo")).toBe(returnTo ?? null);
  }

  async function tenantOfSession(response: request.Response) {
    const session = cookieValue(response, "gp_session");
    expect(session).toBeDefined();
    expect(cookieValue(response, "gp_csrf")).toBeDefined();
    const tenant = await request(app).get("/v1/dashboard/tenant").set("Cookie", `gp_session=${session}`);
    expect(tenant.status, JSON.stringify(tenant.body)).toBe(200);
    return tenant.body.tenant as { id: string; name: string };
  }

  async function sessionCount(userId: string) {
    return prisma.portalSession.count({ where: { userId } });
  }

  async function passwordUser(label: string) {
    const email = newEmail(label);
    const signup = await request(app)
      .post("/v1/portal/signup")
      .send({ tenant_name: `${label} ${randomBytes(4).toString("hex")}`, email, password: "correct-horse-battery" });
    expect(signup.status, JSON.stringify(signup.body)).toBe(201);
    tenantIds.push(signup.body.tenant_id);
    const user = await prisma.portalUser.findUniqueOrThrow({ where: { email } });
    return { user, tenantId: signup.body.tenant_id as string };
  }

  /** A user with neither a password nor a Google link (no flow creates one today), in its own workspace. */
  async function passwordlessUser(label: string) {
    const email = newEmail(label);
    const tenant = await prisma.tenant.create({
      data: { id: `gsi-${randomBytes(6).toString("hex")}`, name: `${label} ${randomBytes(4).toString("hex")}` },
    });
    tenantIds.push(tenant.id);
    const user = await prisma.portalUser.create({ data: { email, passwordHash: null } });
    await prisma.tenantMembership.create({ data: { tenantId: tenant.id, userId: user.id, role: "VIEWER" } });
    return { user, tenantId: tenant.id };
  }

  describe("GET /v1/portal/google/start", () => {
    it("redirects to Google for openid email profile with PKCE S256, a nonce and a browser-bound state", async () => {
      const response = await request(app).get("/v1/portal/google/start").query({ return_to: CONSENT_PATH });
      expect(response.status).toBe(302);
      expect(response.headers["cache-control"]).toBe("no-store");
      const authUrl = new URL(response.headers.location);
      const params = Object.fromEntries(authUrl.searchParams);

      expect(`${authUrl.origin}${authUrl.pathname}`).toBe(`${fake.baseUrl}/auth`);
      expect(params).toMatchObject({
        client_id: CLIENT_ID,
        redirect_uri: SIGNIN_REDIRECT_URI,
        response_type: "code",
        scope: "openid email profile",
        code_challenge_method: "S256",
      });
      expect(params.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(params.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // Identity only: no offline access, no Gmail scope.
      expect(params.access_type).toBeUndefined();

      const binding = cookiesOf(response).find((cookie) => cookie.startsWith(`${BINDING_COOKIE}=`))!;
      expect(binding).toMatch(/HttpOnly/i);
      expect(binding).toMatch(/SameSite=Lax/i);
      expect(binding).toMatch(/Path=\/v1\/portal\/google/);

      const stateHash = createHash("sha256").update(params.state).digest("hex");
      const row = await prisma.portalLoginState.findUniqueOrThrow({ where: { stateHash } });
      expect(row.nonce).toBe(params.nonce);
      expect(row.returnPath).toBe(CONSENT_PATH);
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(10 * 60 * 1000);
      expect(await prisma.portalLoginState.count({ where: { stateHash: params.state } })).toBe(0);
    });

    it.each(["https://evil.example/", "//evil.example", "/\\evil.example"])(
      "refuses return_to=%s with 400 before storing anything",
      async (unsafe) => {
        const response = await request(app).get("/v1/portal/google/start").query({ return_to: unsafe });
        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe("invalid_return_to");
        expect(response.headers.location).toBeUndefined();
        expect(cookieValue(response, BINDING_COOKIE)).toBeUndefined();
        // Not a table-wide count: other test files create sign-in states in the same database.
        expect(await prisma.portalLoginState.count({ where: { returnPath: { contains: "evil.example" } } })).toBe(0);
      },
    );
  });

  describe("GET /v1/portal/google/callback", () => {
    it("creates a user and workspace for a new Google account and signs in with session cookies", async () => {
      const sub = newSub();
      const email = newEmail("new-user");
      const response = await signIn(
        { sub, email, idTokenClaims: { name: "Ada Lovelace" } },
        { return_to: CONSENT_PATH },
      );

      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${WEB_APP_URL}${CONSENT_PATH}`);
      // The binding cookie is cleared.
      expect(cookiesOf(response).find((c) => c.startsWith(`${BINDING_COOKIE}=;`))).toBeDefined();

      const user = await prisma.portalUser.findUniqueOrThrow({
        where: { googleSub: sub },
        include: { memberships: true },
      });
      expect(user).toMatchObject({ email, passwordHash: null, displayName: "Ada Lovelace" });
      expect(user.memberships.map((m) => m.role)).toEqual(["ADMIN"]);

      const tenant = await tenantOfSession(response);
      expect(tenant.id).toBe(user.memberships[0].tenantId);
      expect(tenant.name).toMatch(/^Ada Lovelace's workspace/);

      // The token exchange used the sign-in redirect URI and the PKCE verifier.
      const exchange = fake.requestsTo("/token", "authorization_code").at(-1)!;
      expect(exchange.params.redirect_uri).toBe(SIGNIN_REDIRECT_URI);
      expect(exchange.params.code_verifier).toMatch(/^[A-Za-z0-9_-]{64}$/);
    });

    it("signs an already linked Google account in to the same user, without a new workspace", async () => {
      const sub = newSub();
      const email = newEmail("returning");
      const first = await signIn({ sub, email });
      const firstTenant = await tenantOfSession(first);

      const second = await signIn({ sub, email });
      expect(second.headers.location).toBe(`${WEB_APP_URL}/dashboard`);
      expect((await tenantOfSession(second)).id).toBe(firstTenant.id);
      expect(await prisma.portalUser.count({ where: { googleSub: sub } })).toBe(1);
      const user = await prisma.portalUser.findUniqueOrThrow({
        where: { googleSub: sub },
        include: { memberships: true },
      });
      expect(user.memberships).toHaveLength(1);
    });

    it("does NOT link a password account even when Google says the email is verified", async () => {
      // Signup does not verify emails: whoever created this account may not own the address, and
      // their password would keep working on the linked account.
      const { user } = await passwordUser("prehijack");
      const sessionsBefore = await sessionCount(user.id);
      const sub = newSub();

      const response = await signIn({ sub, email: user.email.toUpperCase() });

      expectRefused(response, "account_conflict");
      const after = await prisma.portalUser.findUniqueOrThrow({ where: { id: user.id } });
      expect(after.googleSub).toBeNull();
      expect(await sessionCount(user.id)).toBe(sessionsBefore);
      expect(await prisma.portalUser.count({ where: { googleSub: sub } })).toBe(0);
    });

    it("links an account with neither a password nor a Google link when the email is verified", async () => {
      const { user, tenantId } = await passwordlessUser("linkable");
      const sub = newSub();

      const response = await signIn({ sub, email: user.email.toUpperCase() });

      expect((await tenantOfSession(response)).id).toBe(tenantId);
      expect((await prisma.portalUser.findUniqueOrThrow({ where: { id: user.id } })).googleSub).toBe(sub);
    });

    it("does NOT link or sign in to an existing account when the Google email is unverified", async () => {
      const { user } = await passwordUser("victim");
      const sessionsBefore = await sessionCount(user.id);
      const sub = newSub();

      const response = await signIn({ sub, email: user.email, idTokenClaims: { email_verified: false } });

      expectRefused(response, "email_not_verified");
      const after = await prisma.portalUser.findUniqueOrThrow({ where: { id: user.id } });
      expect(after.googleSub).toBeNull();
      expect(await sessionCount(user.id)).toBe(sessionsBefore);
      expect(await prisma.portalUser.count({ where: { googleSub: sub } })).toBe(0);
    });

    it("treats an id_token without email_verified as unverified", async () => {
      const sub = newSub();
      const email = newEmail("no-claim");
      const response = await signIn({ sub, email, idTokenClaims: { email_verified: undefined } });

      expectRefused(response, "email_not_verified");
      expect(await prisma.portalUser.count({ where: { OR: [{ googleSub: sub }, { email }] } })).toBe(0);
    });

    it("does not create an account for an unverified email either", async () => {
      const sub = newSub();
      const email = newEmail("unverified");
      const response = await signIn({ sub, email, idTokenClaims: { email_verified: "false" } });

      expectRefused(response, "email_not_verified");
      expect(await prisma.portalUser.count({ where: { OR: [{ googleSub: sub }, { email }] } })).toBe(0);
    });

    it("refuses an email whose account is linked to a different Google account", async () => {
      const email = newEmail("taken");
      const owner = newSub();
      await tenantOfSession(await signIn({ sub: owner, email }));

      const response = await signIn({ sub: newSub(), email });
      expectRefused(response, "account_conflict");
      expect((await prisma.portalUser.findUniqueOrThrow({ where: { email } })).googleSub).toBe(owner);
    });

    it("rejects a replayed state", async () => {
      const started = await start();
      const sub = newSub();
      const first = await callback({ code: consent(started, { sub }), state: started.state }, started.cookie);
      await tenantOfSession(first);
      const user = await prisma.portalUser.findUniqueOrThrow({ where: { googleSub: sub } });
      const sessionsBefore = await sessionCount(user.id);

      const replay = await callback({ code: consent(started, { sub }), state: started.state }, started.cookie);
      expectRefused(replay, "invalid_state");
      expect(await sessionCount(user.id)).toBe(sessionsBefore);
    });

    it("rejects a state started in another browser (login CSRF), and one without the binding cookie", async () => {
      const attacker = await start({ return_to: CONSENT_PATH });
      const victim = await start();
      const sub = newSub();
      const code = consent(attacker, { sub });

      // The attacker's callback URL opened in the victim's browser, which holds its own cookie.
      expectRefused(await callback({ code, state: attacker.state }, victim.cookie), "invalid_state");

      const other = await start();
      expectRefused(await callback({ code: consent(other, { sub }), state: other.state }), "invalid_state");
      expect(await prisma.portalUser.count({ where: { googleSub: sub } })).toBe(0);
    });

    it("a forged callback with the state but not the cookie leaves the real attempt usable", async () => {
      const victim = await start();
      const sub = newSub();

      // Someone who learned the state value, without the victim's cookie.
      const forged = await callback({ code: "forged", state: victim.state });
      expectRefused(forged, "invalid_state");
      expect(cookiesOf(forged).find((c) => c.startsWith(`${BINDING_COOKIE}=`))).toBeUndefined();

      const real = await callback({ code: consent(victim, { sub }), state: victim.state }, victim.cookie);
      await tenantOfSession(real);
      expect(await prisma.portalUser.count({ where: { googleSub: sub } })).toBe(1);
    });

    it("rejects an unknown state", async () => {
      expectRefused(await callback({ code: "x", state: "forged" }, `${BINDING_COOKIE}=forged`), "invalid_state");
    });

    it("rejects an expired state, keeping the stored return path", async () => {
      const started = await start({ return_to: CONSENT_PATH });
      const stateHash = createHash("sha256").update(started.state).digest("hex");
      await prisma.portalLoginState.update({ where: { stateHash }, data: { expiresAt: new Date(Date.now() - 1000) } });

      const response = await callback({ code: consent(started), state: started.state }, started.cookie);
      expectRefused(response, "state_expired", CONSENT_PATH);
    });

    it("a just-expired state survives another sign-in's start and still answers state_expired", async () => {
      const started = await start({ return_to: CONSENT_PATH });
      const stateHash = createHash("sha256").update(started.state).digest("hex");
      await prisma.portalLoginState.update({ where: { stateHash }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const abandoned = await prisma.portalLoginState.create({
        data: {
          stateHash: randomBytes(32).toString("hex"),
          nonce: "abandoned",
          codeVerifier: "abandoned",
          expiresAt: new Date(Date.now() - EXPIRED_STATE_GRACE_MS - 1000),
        },
      });

      // The worst interleaving of a concurrent start: its sweep runs before this callback.
      await start();
      const response = await callback({ code: consent(started), state: started.state }, started.cookie);

      expectRefused(response, "state_expired", CONSENT_PATH);
      // The sweep still deletes rows expired for longer than the grace.
      expect(await prisma.portalLoginState.count({ where: { stateHash: abandoned.stateHash } })).toBe(0);
    });

    it("rejects an id_token whose nonce is not this sign-in's", async () => {
      const sub = newSub();
      const response = await signIn({ sub, nonce: "a-different-nonce" });
      expectRefused(response, "invalid_id_token");
      expect(await prisma.portalUser.count({ where: { googleSub: sub } })).toBe(0);
    });

    it("rejects an id_token without a nonce", async () => {
      const started = await start();
      const sub = newSub();
      const code = fake.issueCode({
        codeChallenge: started.authUrl.searchParams.get("code_challenge")!,
        sub,
        email: newEmail("no-nonce"),
        scope: "openid",
      });
      expectRefused(await callback({ code, state: started.state }, started.cookie), "invalid_id_token");
      expect(await prisma.portalUser.count({ where: { googleSub: sub } })).toBe(0);
    });

    it("rejects an id_token signed with a key Google does not publish", async () => {
      const sub = newSub();
      expectRefused(await signIn({ sub, signWithUnpublishedKey: true }), "invalid_id_token");
      expect(await prisma.portalUser.count({ where: { googleSub: sub } })).toBe(0);
    });

    it("rejects an id_token for another client or from another issuer", async () => {
      expectRefused(await signIn({ idTokenClaims: { aud: "someone-else" } }), "invalid_id_token");
      expectRefused(await signIn({ idTokenClaims: { iss: "https://evil.example" } }), "invalid_id_token");
      const now = Math.floor(Date.now() / 1000);
      expectRefused(await signIn({ idTokenClaims: { exp: now - 600, iat: now - 4200 } }), "invalid_id_token");
    });

    it("checks azp when the id_token has several audiences", async () => {
      const sub = newSub();
      expectRefused(
        await signIn({ sub, idTokenClaims: { aud: [CLIENT_ID, "other-client"], azp: "other-client" } }),
        "invalid_id_token",
      );
      expectRefused(
        await signIn({ sub, idTokenClaims: { aud: [CLIENT_ID, "other-client"], azp: undefined } }),
        "invalid_id_token",
      );
      expect(await prisma.portalUser.count({ where: { googleSub: sub } })).toBe(0);

      await tenantOfSession(await signIn({ sub, idTokenClaims: { aud: [CLIENT_ID, "other-client"], azp: CLIENT_ID } }));
    });

    it("passes on Google's access_denied, back to where the user was headed", async () => {
      const started = await start({ return_to: CONSENT_PATH });
      expectRefused(
        await callback({ error: "access_denied", state: started.state }, started.cookie),
        "access_denied",
        CONSENT_PATH,
      );
    });

    it("ignores a return_to on the callback's own query and falls back to the sign-in page", async () => {
      const started = await start();
      const response = await callback(
        {
          code: consent(started),
          state: started.state,
          return_to: "https://evil.example/",
          returnTo: "//evil.example",
        },
        started.cookie,
      );
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${WEB_APP_URL}/dashboard`);
      await tenantOfSession(response);
    });

    it("leaves Google-only accounts without a password: password login is refused", async () => {
      const email = newEmail("google-only");
      await tenantOfSession(await signIn({ email }));
      const login = await request(app).post("/v1/portal/login").send({ email, password: "any-password-at-all" });
      expect(login.status).toBe(401);
      expect(login.body.error.code).toBe("invalid_credentials");
    });
  });
});
