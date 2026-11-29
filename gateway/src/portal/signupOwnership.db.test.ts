// Audit #8: with SIGNUP_ALLOWED_EMAILS set, a new account needs proof that the person owns the
// address, not only an address on the list. Password sign-up needs a single-use invitation the
// operator issued for that address (portal/signupInvitations.ts); Sign in with Google needs Google
// to say the email is verified. Real Postgres, and the local fake of Google's token and JWKS
// endpoints (test/fakeGoogle.ts).
//
// Negative cases: a listed address with no invitation, with a used, expired, revoked or
// someone else's invitation, or racing a second sign-up with the same invitation creates no extra
// account; a failed sign-up leaves its invitation usable; an unverified Google email creates
// nothing; an unlisted address is refused as before, invitation or not.
import { randomBytes } from "crypto";
import type { Express } from "express";
import { MembershipRole, type PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, useTestDatabase } from "../test/db";
import { FakeGoogle } from "../test/fakeGoogle";

const CLIENT_ID = "ownership-client.apps.googleusercontent.com";
const CLIENT_SECRET = "ownership-client-secret";
const SIGNIN_REDIRECT_URI = "http://localhost:3000/v1/portal/google/callback";
const WEB_APP_URL = "http://web.test";

const run = randomBytes(4).toString("hex");
const LISTED_DOMAIN = `owned-${run}.test`;
const UNLISTED_DOMAIN = `elsewhere-${run}.test`;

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
process.env.SIGNUP_ALLOWED_EMAILS = `@${LISTED_DOMAIN}`;

const { createApp } = await import("../app");
const invitations = await import("./signupInvitations");

const INVITATION_REQUIRED = {
  error: {
    code: "invitation_required",
    message:
      "This Gatepoint only accepts invited emails. Open the invitation link you were sent, or continue with Google using this address.",
  },
};
const INVITATION_INVALID = {
  error: {
    code: "invitation_invalid",
    message: "This invitation link has expired, has already been used, or is for a different email address.",
  },
};

function cookieValue(response: request.Response, name: string): string | undefined {
  const cookie = ([] as string[])
    .concat(response.headers["set-cookie"] ?? [])
    .find((value) => value.startsWith(`${name}=`));
  const value = cookie?.split(";")[0].slice(name.length + 1);
  return value ? decodeURIComponent(value) : undefined;
}

describe.skipIf(!databaseUrl)("email ownership for gated sign-up (real database, fake Google)", () => {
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

  const listed = (who: string) => `${who}-${randomBytes(3).toString("hex")}-${run}@${LISTED_DOMAIN}`;
  const workspace = () => `ownership ${randomBytes(4).toString("hex")} ${run}`;

  const signup = (email: string, options: { invitation?: string; tenantName?: string } = {}) =>
    request(app)
      .post("/v1/portal/signup")
      .send({
        tenant_name: options.tenantName ?? workspace(),
        email,
        password,
        ...(options.invitation !== undefined ? { invitation: options.invitation } : {}),
      });

  const invite = async (email: string) => (await invitations.createSignupInvitation({ email })).secret;

  const invitationFor = (secret: string) =>
    prisma.signupInvitation.findUniqueOrThrow({ where: { secretHash: invitations.hashInvitationSecret(secret) } });

  const refusedAudits = (email: string) =>
    prisma.auditLog.findMany({
      where: { eventType: "signup.refused", metadata: { path: ["email"], equals: email } },
    });

  async function expectNothingCreated(email: string, tenantName?: string) {
    expect(await prisma.portalUser.count({ where: { email } })).toBe(0);
    if (tenantName) expect(await prisma.tenant.count({ where: { name: tenantName } })).toBe(0);
  }

  async function googleSignIn(identity: { sub: string; email: string; emailVerified?: boolean }) {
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
      idTokenClaims: identity.emailVerified === false ? { email_verified: false } : {},
    });
    return request(app)
      .get("/v1/portal/google/callback")
      .query({ code, state })
      .set("Cookie", `gp_google_signin=${state}`);
  }

  describe("password sign-up", () => {
    it("refuses a listed address with no invitation, creates nothing, and audits it", async () => {
      const email = listed("typed");
      const tenantName = workspace();
      const response = await signup(email, { tenantName });

      expect(response.status).toBe(403);
      expect(response.body).toEqual(INVITATION_REQUIRED);
      expect(cookieValue(response, "gp_session")).toBeUndefined();
      await expectNothingCreated(email, tenantName);

      const [audit, ...more] = await refusedAudits(email);
      expect(more).toEqual([]);
      expect(audit).toMatchObject({
        tenantId: "system",
        success: false,
        errorCode: "invitation_required",
        metadata: { email, method: "password" },
      });
    });

    it("answers a listed address without an invitation the same way whether or not it has an account", async () => {
      const existing = listed("existing");
      const tenant = await prisma.tenant.create({
        data: { id: `ownership-${randomBytes(6).toString("hex")}`, name: `existing ${existing}` },
      });
      const user = await prisma.portalUser.create({
        data: { email: existing, passwordHash: await bcrypt.hash(password, 4) },
      });
      await prisma.tenantMembership.create({
        data: { tenantId: tenant.id, userId: user.id, role: MembershipRole.ADMIN },
      });

      const forExisting = await signup(existing);
      const forMissing = await signup(listed("missing"));
      expect(forExisting.status).toBe(403);
      expect(forExisting.body).toEqual(forMissing.body);
      expect(forExisting.body).toEqual(INVITATION_REQUIRED);
    });

    it("creates the account with a valid invitation for that address, and uses the invitation up", async () => {
      const email = listed("invited");
      const secret = await invite(email);

      const response = await signup(email.toUpperCase(), { invitation: secret });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.body.email).toBe(email);
      expect(cookieValue(response, "gp_session")).toBeDefined();

      const user = await prisma.portalUser.findUniqueOrThrow({ where: { email } });
      const used = await invitationFor(secret);
      expect(used.usedAt).not.toBeNull();
      expect(used.userId).toBe(user.id);
    });

    it("refuses a reused invitation, even for another listed address", async () => {
      const email = listed("first");
      const secret = await invite(email);
      expect((await signup(email, { invitation: secret })).status).toBe(201);

      const again = await signup(email, { invitation: secret });
      expect(again.status).toBe(403);
      expect(again.body).toEqual(INVITATION_INVALID);

      const other = listed("second");
      const tenantName = workspace();
      const forOther = await signup(other, { invitation: secret, tenantName });
      expect(forOther.status).toBe(403);
      expect(forOther.body).toEqual(INVITATION_INVALID);
      await expectNothingCreated(other, tenantName);
    });

    it("refuses an expired invitation and leaves it unused", async () => {
      const email = listed("late");
      const secret = await invite(email);
      await prisma.signupInvitation.update({
        where: { secretHash: invitations.hashInvitationSecret(secret) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      const tenantName = workspace();
      const response = await signup(email, { invitation: secret, tenantName });
      expect(response.status).toBe(403);
      expect(response.body).toEqual(INVITATION_INVALID);
      await expectNothingCreated(email, tenantName);
      expect((await invitationFor(secret)).usedAt).toBeNull();

      const [audit] = await refusedAudits(email);
      expect(audit).toMatchObject({ errorCode: "invitation_invalid", metadata: { email, method: "password" } });
    });

    it("refuses a revoked invitation", async () => {
      const email = listed("revoked");
      const { invitation, secret } = await invitations.createSignupInvitation({ email });
      expect((await invitations.revokeSignupInvitation(invitation.id)).changed).toBe(true);

      const response = await signup(email, { invitation: secret });
      expect(response.status).toBe(403);
      expect(response.body).toEqual(INVITATION_INVALID);
      await expectNothingCreated(email);
    });

    it("refuses an invitation issued for a different address", async () => {
      const secret = await invite(listed("intended"));
      const other = listed("taker");
      const response = await signup(other, { invitation: secret });
      expect(response.status).toBe(403);
      expect(response.body).toEqual(INVITATION_INVALID);
      await expectNothingCreated(other);
    });

    it("refuses a made-up or malformed invitation", async () => {
      const email = listed("guesser");
      for (const invitation of [`gpsi_${randomBytes(32).toString("base64url")}`, "not-an-invitation", ""]) {
        const response = await signup(email, { invitation });
        expect(response.status, invitation).toBe(403);
        expect(response.body).toEqual(INVITATION_INVALID);
      }
      await expectNothingCreated(email);
    });

    it("creates one account when two sign-ups race with the same invitation", async () => {
      const email = listed("racer");
      const secret = await invite(email);
      const [first, second] = await Promise.all([
        signup(email, { invitation: secret }),
        signup(email, { invitation: secret }),
      ]);
      const statuses = [first.status, second.status].sort();
      expect(statuses[0]).toBe(201);
      expect(statuses[1]).toBeGreaterThanOrEqual(400);
      expect(await prisma.portalUser.count({ where: { email } })).toBe(1);
    });

    it("leaves the invitation usable when the sign-up fails for another reason", async () => {
      const email = listed("retry");
      const secret = await invite(email);
      const taken = await prisma.tenant.create({
        data: { id: `ownership-${randomBytes(6).toString("hex")}`, name: workspace() },
      });

      const clash = await signup(email, { invitation: secret, tenantName: taken.name });
      expect(clash.status).toBe(409);
      expect(clash.body.error.code).toBe("tenant_exists");
      expect((await invitationFor(secret)).usedAt).toBeNull();

      const retry = await signup(email, { invitation: secret });
      expect(retry.status, JSON.stringify(retry.body)).toBe(201);
      await prisma.tenant.delete({ where: { id: taken.id } });
    });
  });

  describe("createPortalAccount, for any future caller", () => {
    const account = (email: string, extra: { passwordHash: string | null; googleSub?: string }) => ({
      tenantName: workspace(),
      email,
      displayName: null,
      ...extra,
    });

    it("refuses a listed address with no proof of ownership", async () => {
      const { createPortalAccount } = await import("./accounts");
      const email = listed("backstop");
      await expect(createPortalAccount(account(email, { passwordHash: "x" }))).rejects.toMatchObject({
        code: "invitation_required",
      });
      await expect(
        createPortalAccount(account(email, { passwordHash: null, googleSub: `backstop-${run}` })),
      ).rejects.toMatchObject({ code: "invitation_required" });
      await expectNothingCreated(email);
    });

    it("does not take Google's word for an account that also gets a password", async () => {
      const { createPortalAccount } = await import("./accounts");
      const email = listed("mixed");
      await expect(
        createPortalAccount(account(email, { passwordHash: "x", googleSub: `mixed-${run}` }), {
          kind: "google_verified",
        }),
      ).rejects.toMatchObject({ code: "invitation_required" });
      await expect(
        createPortalAccount(account(email, { passwordHash: "x" }), { kind: "google_verified" }),
      ).rejects.toMatchObject({ code: "invitation_required" });
      await expectNothingCreated(email);
    });
  });

  describe("unlisted addresses (unchanged)", () => {
    it("refuses an unlisted address with signup_not_allowed, with or without an invitation", async () => {
      const email = `outsider-${run}@${UNLISTED_DOMAIN}`;
      for (const invitation of [undefined, `gpsi_${randomBytes(32).toString("base64url")}`]) {
        const response = await signup(email, { invitation });
        expect(response.status).toBe(403);
        expect(response.body).toEqual({
          error: { code: "signup_not_allowed", message: "This Gatepoint only accepts invited emails." },
        });
      }
      await expectNothingCreated(email);
    });

    it("will not issue an invitation for an unlisted address", async () => {
      await expect(invitations.createSignupInvitation({ email: `nope-${run}@${UNLISTED_DOMAIN}` })).rejects.toThrow(
        /SIGNUP_ALLOWED_EMAILS/,
      );
    });
  });

  describe("operator command (signup-invite)", () => {
    it("creates a link that signs up its address, lists it, and refuses to revoke it once used", async () => {
      const { run: cli } = await import("../cli/signupInvite");
      const email = listed("cli");
      const lines: string[] = [];
      await cli(["create", email.toUpperCase(), "--label", "pilot user", "--days", "2"], (line) => lines.push(line));

      const link = lines.map((line) => line.trim()).find((line) => line.startsWith(`${WEB_APP_URL}/dashboard#`));
      expect(link).toBeDefined();
      const secret = new URLSearchParams(new URL(link!).hash.slice(1)).get("signup_invite")!;
      expect(secret).toMatch(/^gpsi_/);
      const row = await invitationFor(secret);
      expect(row).toMatchObject({ email, label: "pilot user", usedAt: null });
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(47 * 60 * 60_000);
      // Only the hash is stored.
      expect(JSON.stringify(row)).not.toContain(secret);

      const listing: string[] = [];
      await cli(["list"], (line) => listing.push(line));
      expect(listing.find((line) => line.startsWith(row.id))).toMatch(/ready/);

      expect((await signup(email, { invitation: secret })).status).toBe(201);
      const revoke: string[] = [];
      await cli(["revoke", row.id], (line) => revoke.push(line));
      expect(revoke.join(" ")).toContain("already used");
    });

    it("refuses an unlisted address and a bad --days", async () => {
      const { run: cli, CliError } = await import("../cli/signupInvite");
      await expect(cli(["create", `cli-${run}@${UNLISTED_DOMAIN}`], () => undefined)).rejects.toBeInstanceOf(CliError);
      await expect(cli(["create", listed("days"), "--days", "0"], () => undefined)).rejects.toBeInstanceOf(CliError);
      await expect(cli(["create", listed("days"), "--days", "91"], () => undefined)).rejects.toBeInstanceOf(CliError);
    });
  });

  describe("Sign in with Google", () => {
    const sub = () => `ownership-sub-${randomBytes(6).toString("hex")}-${run}`;

    it("refuses a listed address whose email Google has not verified, and creates nothing", async () => {
      const email = listed("unverified");
      const googleSub = sub();
      const response = await googleSignIn({ sub: googleSub, email, emailVerified: false });

      expect(response.status).toBe(302);
      const location = new URL(response.headers.location);
      expect(location.searchParams.get("google_error")).toBe("email_not_verified");
      expect(cookieValue(response, "gp_session")).toBeUndefined();
      expect(await prisma.portalUser.count({ where: { OR: [{ email }, { googleSub }] } })).toBe(0);
    });

    it("creates the account for a verified listed address without an invitation", async () => {
      const email = listed("verified");
      const response = await googleSignIn({ sub: sub(), email });
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${WEB_APP_URL}/dashboard`);
      expect(cookieValue(response, "gp_session")).toBeDefined();
      const user = await prisma.portalUser.findUnique({ where: { email }, include: { memberships: true } });
      expect(user?.passwordHash).toBeNull();
      expect(user?.memberships).toHaveLength(1);
    });
  });
});
