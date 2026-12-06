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
//
// Google's email_verified alone is old news for an address on a company domain (Google checked it
// once, when someone made a personal Google account with it, and keeps saying so after that
// mailbox is gone), so it counts only for a Google-managed account of that domain (the `hd` claim)
// or a Gmail address. Any other Google sign-up for a listed address is sent to the invitation.
import { randomBytes } from "crypto";
import type { Express } from "express";
import { MembershipRole, type PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import request from "supertest";
import { domainToASCII } from "url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createLogger } from "../lib/logger";
import { cleanupTenants, useTestDatabase } from "../test/db";
import { FakeGoogle } from "../test/fakeGoogle";

// Lets one test make the route's read-only invitation check pass for an invitation the claim will
// then refuse: what happens when it expires or is revoked between the two.
const precheck = vi.hoisted(() => ({ forceUsable: false }));
vi.mock("./signupInvitations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./signupInvitations")>();
  return {
    ...actual,
    isUsableSignupInvitation: async (secret: string, email: string) =>
      precheck.forceUsable || actual.isUsableSignupInvitation(secret, email),
  };
});

const CLIENT_ID = "ownership-client.apps.googleusercontent.com";
const CLIENT_SECRET = "ownership-client-secret";
const SIGNIN_REDIRECT_URI = "http://localhost:3000/v1/portal/google/callback";
const WEB_APP_URL = "http://web.test";

const run = randomBytes(4).toString("hex");
const LISTED_DOMAIN = `owned-${run}.test`;
const UNLISTED_DOMAIN = `elsewhere-${run}.test`;
// One exact address on a company domain and one on Gmail, besides the whole LISTED_DOMAIN.
const EXACT_ADDRESS = `exact-${run}@exact-${run}.test`;
const GMAIL_ADDRESS = `ownership.${run}@gmail.com`;
// An internationalized domain, listed in its Unicode spelling.
const IDN_DOMAIN = `bücher-${run}.test`;
const IDN_DOMAIN_ASCII = domainToASCII(IDN_DOMAIN);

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
process.env.SIGNUP_ALLOWED_EMAILS = `@${LISTED_DOMAIN}, ${EXACT_ADDRESS}, ${GMAIL_ADDRESS}, @${IDN_DOMAIN}`;

const { createApp } = await import("../app");
const invitations = await import("./signupInvitations");

const INVITATION_REQUIRED = {
  error: {
    code: "invitation_required",
    message:
      "This Gatepoint only accepts invited emails. Open the invitation link you were sent, or continue with Google if this is a Gmail or Google Workspace address.",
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
  // Everything the gateway logs while this suite runs, to check no invitation secret is in it.
  const logLines: string[] = [];

  beforeAll(async () => {
    app = createApp({
      logger: createLogger({ level: "debug", destination: { write: (line: string) => logLines.push(line) } }),
    });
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
        where: {
          eventType: { in: ["signup.refused", "signup.invitation.created", "signup.invitation.revoked"] },
          metadata: { path: ["email"], string_contains: run },
        },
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

  async function googleSignIn(identity: { sub: string; email: string; emailVerified?: boolean; hd?: string }) {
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
        ...(identity.emailVerified === false ? { email_verified: false } : {}),
        ...(identity.hd === undefined ? {} : { hd: identity.hd }),
      },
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

    it("audits an invitation that stops working between the check and the claim", async () => {
      const email = listed("lapsed");
      const { invitation, secret } = await invitations.createSignupInvitation({ email });
      await invitations.revokeSignupInvitation(invitation.id);

      const tenantName = workspace();
      precheck.forceUsable = true;
      let response: request.Response;
      try {
        response = await signup(email, { invitation: secret, tenantName });
      } finally {
        precheck.forceUsable = false;
      }
      expect(response.status).toBe(403);
      expect(response.body).toEqual(INVITATION_INVALID);
      await expectNothingCreated(email, tenantName);

      const [audit, ...more] = await refusedAudits(email);
      expect(more).toEqual([]);
      expect(audit).toMatchObject({ errorCode: "invitation_invalid", metadata: { email, method: "password" } });
    });
  });

  // Sign-up only takes ASCII addresses; the operator may type the Unicode spelling into signup-invite.
  describe("internationalized domains", () => {
    it("matches an invitation issued with the Unicode spelling to a sign-up with the ASCII one", async () => {
      const who = `unicode-invite-${randomBytes(3).toString("hex")}-${run}`;
      const secret = await invite(`${who}@${IDN_DOMAIN.toUpperCase()}`);
      expect((await invitationFor(secret)).email).toBe(`${who}@${IDN_DOMAIN_ASCII}`);
      expect(await invitations.isUsableSignupInvitation(secret, `${who}@${IDN_DOMAIN}`)).toBe(true);

      const response = await signup(`${who}@${IDN_DOMAIN_ASCII}`, { invitation: secret });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.body.email).toBe(`${who}@${IDN_DOMAIN_ASCII}`);
    });
  });

  describe("accounts no one proved they own (from before this change)", () => {
    it("lists password accounts with no invitation and no Google link, and nothing else", async () => {
      const { run: cli } = await import("../cli/signupInvite");
      const squatted = listed("squatted");
      await prisma.portalUser.create({ data: { email: squatted, passwordHash: await bcrypt.hash(password, 4) } });

      const invited = listed("proven");
      expect((await signup(invited, { invitation: await invite(invited) })).status).toBe(201);
      const linked = listed("linked");
      await prisma.portalUser.create({
        data: { email: linked, passwordHash: await bcrypt.hash(password, 4), googleSub: `linked-${run}` },
      });
      const googleOnly = listed("googleonly");
      await prisma.portalUser.create({ data: { email: googleOnly, passwordHash: null } });

      const lines: string[] = [];
      await cli(["unproven"], (line) => lines.push(line));
      const output = lines.join("\n");
      expect(output).toContain(squatted);
      for (const proven of [invited, linked, googleOnly]) expect(output).not.toContain(proven);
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
      const google = { kind: "google", hostedDomain: LISTED_DOMAIN } as const;
      await expect(
        createPortalAccount(account(email, { passwordHash: "x", googleSub: `mixed-${run}` }), google),
      ).rejects.toMatchObject({ code: "invitation_required" });
      await expect(createPortalAccount(account(email, { passwordHash: "x" }), google)).rejects.toMatchObject({
        code: "invitation_required",
      });
      await expectNothingCreated(email);
    });

    it("does not take Google's word for a company address it does not manage", async () => {
      const { createPortalAccount } = await import("./accounts");
      const email = listed("unmanaged");
      for (const hostedDomain of [null, UNLISTED_DOMAIN]) {
        await expect(
          createPortalAccount(account(email, { passwordHash: null, googleSub: `unmanaged-${run}` }), {
            kind: "google",
            hostedDomain,
          }),
        ).rejects.toMatchObject({ code: "invitation_required" });
      }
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

      // The audit entry says who ran the command (OS user and host), and never holds the secret.
      const created = await prisma.auditLog.findFirstOrThrow({
        where: { eventType: "signup.invitation.created", metadata: { path: ["invitationId"], equals: row.id } },
      });
      const { hostname, userInfo } = await import("os");
      expect(created.metadata).toMatchObject({ operator: `${userInfo().username}@${hostname()}` });
      expect(JSON.stringify(created)).not.toContain(secret);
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

    async function expectCreated(response: request.Response, email: string) {
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${WEB_APP_URL}/dashboard`);
      expect(cookieValue(response, "gp_session")).toBeDefined();
      const user = await prisma.portalUser.findUnique({ where: { email }, include: { memberships: true } });
      expect(user?.passwordHash).toBeNull();
      expect(user?.memberships).toHaveLength(1);
    }

    async function expectSentToInvitation(response: request.Response, email: string, googleSub: string) {
      expect(response.status).toBe(302);
      expect(new URL(response.headers.location).searchParams.get("google_error")).toBe("invitation_required");
      expect(cookieValue(response, "gp_session")).toBeUndefined();
      expect(await prisma.portalUser.count({ where: { OR: [{ email }, { googleSub }] } })).toBe(0);
      const [audit, ...more] = await refusedAudits(email);
      expect(more).toEqual([]);
      expect(audit).toMatchObject({ errorCode: "invitation_required", metadata: { email, method: "google" } });
    }

    it("creates the account for a Google Workspace account of the listed domain without an invitation", async () => {
      const email = listed("workspace");
      await expectCreated(await googleSignIn({ sub: sub(), email, hd: LISTED_DOMAIN }), email);
    });

    it("creates the account for a listed Gmail address without an invitation", async () => {
      await expectCreated(await googleSignIn({ sub: sub(), email: GMAIL_ADDRESS }), GMAIL_ADDRESS);
    });

    it("sends a personal Google account on the listed domain (no hd) to the invitation", async () => {
      const email = listed("personal");
      const googleSub = sub();
      await expectSentToInvitation(await googleSignIn({ sub: googleSub, email }), email, googleSub);
    });

    it("sends a Google account managed by another domain (mismatched hd) to the invitation", async () => {
      const email = listed("mismatched");
      const googleSub = sub();
      await expectSentToInvitation(
        await googleSignIn({ sub: googleSub, email, hd: UNLISTED_DOMAIN }),
        email,
        googleSub,
      );
    });

    it("applies the same rule to an exact address on a company domain", async () => {
      const googleSub = sub();
      await expectSentToInvitation(
        await googleSignIn({ sub: googleSub, email: EXACT_ADDRESS }),
        EXACT_ADDRESS,
        googleSub,
      );
      await expectCreated(
        await googleSignIn({ sub: googleSub, email: EXACT_ADDRESS, hd: EXACT_ADDRESS.split("@")[1] }),
        EXACT_ADDRESS,
      );
    });
  });

  // Last: by now the suite has issued, used, refused and revoked invitations through the routes.
  it("never writes an invitation secret to the gateway's logs or audit entries", async () => {
    const email = listed("logged");
    const secret = await invite(email);
    expect((await signup(listed("other"), { invitation: secret })).status).toBe(403);
    expect((await signup(email, { invitation: secret })).status).toBe(201);
    expect((await signup(email, { invitation: secret })).status).toBe(403);

    await vi.waitFor(() => expect(logLines.length).toBeGreaterThan(0));
    expect(logLines.join("\n")).not.toContain(secret);
    expect(logLines.join("\n")).not.toMatch(/gpsi_[A-Za-z0-9_-]{43}/);
    const audits = await prisma.auditLog.findMany({ where: { metadata: { path: ["email"], string_contains: run } } });
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toMatch(/gpsi_[A-Za-z0-9_-]{43}/);
  });
});
