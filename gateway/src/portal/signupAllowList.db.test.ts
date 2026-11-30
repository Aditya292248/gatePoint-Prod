// SIGNUP_ALLOWED_EMAILS end to end against a real Postgres and the local fake of Google's token and
// JWKS endpoints (test/fakeGoogle.ts). Nothing is mocked: the list comes from the environment the
// way it does in production, read once by getConfig(). Password sign-up for a listed address also
// needs an invitation (audit #8); signupOwnership.db.test.ts covers that part.
//
// Negative cases: an unlisted verified Google account creates no user and no tenant (and is sent
// back with google_error=signup_not_allowed, no session); an unlisted address is refused by
// password sign-up with the same 403 whether or not an account with it exists, and creates
// nothing; each refusal leaves a signup.refused entry in the ops audit log.
import { randomBytes } from "crypto";
import type { Express } from "express";
import { MembershipRole, type PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, useTestDatabase } from "../test/db";
import { FakeGoogle } from "../test/fakeGoogle";

const CLIENT_ID = "allowlist-client.apps.googleusercontent.com";
const CLIENT_SECRET = "allowlist-client-secret";
const SIGNIN_REDIRECT_URI = "http://localhost:3000/v1/portal/google/callback";
const WEB_APP_URL = "http://web.test";

// Unique per run, so these domains and addresses cannot collide with other suites' accounts.
const run = randomBytes(4).toString("hex");
const LISTED_EMAIL = `priya-${run}@acme-${run}.test`;
const LISTED_DOMAIN = `invited-${run}.test`;
const UNLISTED_DOMAIN = `outsider-${run}.test`;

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
process.env.RATE_LIMIT_PORTAL_AUTH_PER_MIN = "1000";
const databaseUrl = useTestDatabase();
// After useTestDatabase(), which blanks it for every other suite. Mixed case and spacing on
// purpose: the gateway normalizes entries.
process.env.SIGNUP_ALLOWED_EMAILS = ` ${LISTED_EMAIL.toUpperCase()} , @${LISTED_DOMAIN.toUpperCase()} `;

const { createApp } = await import("../app");
const { createSignupInvitation } = await import("./signupInvitations");

const REFUSAL = {
  error: { code: "signup_not_allowed", message: "This Gatepoint only accepts invited emails." },
};

function cookieValue(response: request.Response, name: string): string | undefined {
  const cookie = ([] as string[])
    .concat(response.headers["set-cookie"] ?? [])
    .find((value) => value.startsWith(`${name}=`));
  const value = cookie?.split(";")[0].slice(name.length + 1);
  return value ? decodeURIComponent(value) : undefined;
}

describe.skipIf(!databaseUrl)("sign-up allow-list (real database, fake Google)", () => {
  let app: Express;
  let prisma: PrismaClient;
  const password = `pw-${randomBytes(8).toString("hex")}`;

  beforeAll(async () => {
    app = createApp();
    ({ prisma } = await import("../prisma"));
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.portalUser.findMany({
        where: { email: { contains: run } },
        include: { memberships: true },
      });
      await cleanupTenants(prisma, [...new Set(users.flatMap((user) => user.memberships.map((m) => m.tenantId)))]);
      await prisma.portalUser.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
      await prisma.signupInvitation.deleteMany({ where: { email: { contains: run } } });
      await prisma.auditLog.deleteMany({
        where: { eventType: "signup.refused", metadata: { path: ["email"], string_contains: run } },
      });
      await prisma.$disconnect();
    }
    await fake.close();
  });

  const signup = (
    email: string,
    tenantName = `allowlist ${randomBytes(4).toString("hex")} ${run}`,
    invitation?: string,
  ) =>
    request(app)
      .post("/v1/portal/signup")
      .send({ tenant_name: tenantName, email, password, ...(invitation ? { invitation } : {}) });

  /** A listed address signing up with the invitation the operator sent it. */
  const invitedSignup = async (email: string) =>
    signup(email, undefined, (await createSignupInvitation({ email })).secret);

  const refusedAudits = (email: string) =>
    prisma.auditLog.findMany({
      where: { eventType: "signup.refused", metadata: { path: ["email"], equals: email } },
    });

  /** An account that exists without going through sign-up (as if created before the list was set). */
  async function seedExistingUser(email: string, options: { googleSub?: string } = {}) {
    const tenant = await prisma.tenant.create({
      data: { id: `allowlist-${randomBytes(6).toString("hex")}`, name: `existing ${email}` },
    });
    const user = await prisma.portalUser.create({
      data: {
        email,
        passwordHash: options.googleSub ? null : await bcrypt.hash(password, 4),
        googleSub: options.googleSub ?? null,
      },
    });
    await prisma.tenantMembership.create({
      data: { tenantId: tenant.id, userId: user.id, role: MembershipRole.ADMIN },
    });
    return { tenant, user };
  }

  /** Runs "Continue with Google" end to end as this Google account. */
  async function googleSignIn(identity: { sub: string; email: string; name?: string; hd?: string }) {
    const start = await request(app).get("/v1/portal/google/start");
    expect(start.status, JSON.stringify(start.body)).toBe(302);
    const authUrl = new URL(start.headers.location);
    const state = authUrl.searchParams.get("state")!;
    const code = fake.issueCode({
      codeChallenge: authUrl.searchParams.get("code_challenge")!,
      nonce: authUrl.searchParams.get("nonce")!,
      sub: identity.sub,
      email: identity.email,
      scope: "openid email profile",
      idTokenClaims: {
        ...(identity.name ? { name: identity.name } : {}),
        ...(identity.hd ? { hd: identity.hd } : {}),
      },
    });
    return request(app)
      .get("/v1/portal/google/callback")
      .query({ code, state })
      .set("Cookie", `gp_google_signin=${state}`);
  }

  describe("password sign-up", () => {
    // The list itself was written in upper case with spaces around entries.
    it("lets a listed address sign up, whatever its case", async () => {
      const response = await invitedSignup(LISTED_EMAIL.replace("priya", "Priya").replace("acme", "ACME"));
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.body.email).toBe(LISTED_EMAIL);
      expect(cookieValue(response, "gp_session")).toBeDefined();
    });

    it("lets any address in a listed domain sign up", async () => {
      const email = `omar-${run}@${LISTED_DOMAIN.toUpperCase()}`;
      const response = await invitedSignup(email);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.body.email).toBe(email.toLowerCase());
    });

    it("refuses an unlisted address, creates nothing, and audits the refusal", async () => {
      const email = `stranger-${run}@${UNLISTED_DOMAIN}`;
      const tenantName = `refused workspace ${run}`;
      const response = await signup(email, tenantName);

      expect(response.status).toBe(403);
      expect(response.body).toEqual(REFUSAL);
      expect(cookieValue(response, "gp_session")).toBeUndefined();
      expect(await prisma.portalUser.count({ where: { email } })).toBe(0);
      expect(await prisma.tenant.count({ where: { name: tenantName } })).toBe(0);

      const [audit, ...more] = await refusedAudits(email);
      expect(more).toEqual([]);
      expect(audit).toMatchObject({
        tenantId: "system",
        success: false,
        errorCode: "signup_not_allowed",
        metadata: { email, method: "password" },
      });
    });

    it("answers an unlisted address the same way whether or not an account with it exists", async () => {
      const existing = `existing-${run}@${UNLISTED_DOMAIN}`;
      await seedExistingUser(existing);
      const missing = `missing-${run}@${UNLISTED_DOMAIN}`;

      const forExisting = await signup(existing);
      const forMissing = await signup(missing);
      expect(forExisting.status).toBe(403);
      expect(forMissing.status).toBe(403);
      expect(forExisting.body).toEqual(forMissing.body);
    });

    it("still says user_exists to a listed address that already has an account", async () => {
      const response = await invitedSignup(LISTED_EMAIL);
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("user_exists");
    });

    it("lets an existing account that is not on the list sign in with its password", async () => {
      const email = `legacy-${run}@${UNLISTED_DOMAIN}`;
      const { tenant } = await seedExistingUser(email);
      const response = await request(app).post("/v1/portal/login").send({ email, password });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.tenant_id).toBe(tenant.id);
      expect(cookieValue(response, "gp_session")).toBeDefined();
    });
  });

  describe("Sign in with Google", () => {
    const sub = () => `allowlist-sub-${randomBytes(6).toString("hex")}-${run}`;

    // Managed by that domain's Google Workspace (hd); signupOwnership.db.test.ts has the other cases.
    it("creates an account for a Workspace Google account in a listed domain", async () => {
      const email = `lena-${run}@${LISTED_DOMAIN}`;
      const response = await googleSignIn({ sub: sub(), email, hd: LISTED_DOMAIN });
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${WEB_APP_URL}/dashboard`);
      expect(cookieValue(response, "gp_session")).toBeDefined();
      const user = await prisma.portalUser.findUnique({ where: { email }, include: { memberships: true } });
      expect(user?.memberships).toHaveLength(1);
    });

    it("an unlisted verified Google account creates no user and no tenant", async () => {
      const email = `intruder-${run}@${UNLISTED_DOMAIN}`;
      const googleSub = sub();
      const name = `Intruder ${run}`;
      const response = await googleSignIn({ sub: googleSub, email, name });

      expect(response.status).toBe(302);
      const location = new URL(response.headers.location);
      expect(`${location.origin}${location.pathname}`).toBe(`${WEB_APP_URL}/dashboard`);
      expect(location.searchParams.get("google_error")).toBe("signup_not_allowed");
      expect(cookieValue(response, "gp_session")).toBeUndefined();
      expect(cookieValue(response, "gp_csrf")).toBeUndefined();

      expect(await prisma.portalUser.count({ where: { OR: [{ email }, { googleSub }] } })).toBe(0);
      // Google sign-up names the workspace "<name>'s workspace".
      expect(await prisma.tenant.count({ where: { name: { startsWith: name } } })).toBe(0);

      const [audit] = await refusedAudits(email);
      expect(audit).toMatchObject({
        tenantId: "system",
        success: false,
        errorCode: "signup_not_allowed",
        metadata: { email, method: "google" },
      });
    });

    it("lets an existing Google account that is not on the list keep signing in", async () => {
      const email = `early-${run}@${UNLISTED_DOMAIN}`;
      const googleSub = sub();
      const { tenant, user } = await seedExistingUser(email, { googleSub });

      const response = await googleSignIn({ sub: googleSub, email });
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${WEB_APP_URL}/dashboard`);
      const token = cookieValue(response, "gp_session");
      expect(token).toBeDefined();
      const session = await prisma.portalSession.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
      });
      expect(session?.tenantId).toBe(tenant.id);
    });
  });
});
