// Confirming the address of a new password account, and resetting a password, against a real
// Postgres with Resend replaced by test/fakeResend.ts. RESEND_API_KEY is set, as in production, so
// sign-up asks new accounts to confirm their address.
//
// Negative cases: a new account cannot sign in with its password before confirming; the link does
// not confirm without the password the account was created with (so a click by the address's owner
// cannot confirm an account someone else made with it); a used, expired, malformed or other-kind
// link is refused, as is one the account's other link was used before; sign-up, resend and password reset
// answer the same whether or not the address has an account (and resend whether or not it is
// confirmed); an account gets at most MAX_LINKS_PER_HOUR links of a kind in an hour.
import { randomBytes } from "crypto";
import type { Express } from "express";
import { MembershipRole, type EmailTokenPurpose, type PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { sha256Hex } from "../lib/hash";
import { cleanupTenants, cookieValue, useTestDatabase } from "../test/db";
import { stubResend, tokenIn } from "../test/fakeResend";

const WEB_APP_URL = "http://web.test";
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.RATE_LIMIT_PORTAL_AUTH_PER_MIN = "1000";
const databaseUrl = useTestDatabase();
// After useTestDatabase(), which blanks them for every other suite.
process.env.RESEND_API_KEY = "re_test_key";
process.env.EMAIL_FROM = "Gatepoint <noreply@mail.example.test>";
const resend = stubResend();

const { createApp } = await import("../app");
const { MAX_LINKS_PER_HOUR } = await import("../portal/emailTokens");
const { createPortalSession } = await import("../utils/session");

const run = randomBytes(4).toString("hex");
const address = (label: string) => `${label}-${run}@example.test`;
const workspace = (label: string) => `email ${label} ${run}`;
const PASSWORD = "a-long-password";
const CONSENT_PATH = "/connect/consent?request=req-1";

/** Long enough for an email the route started after answering to have gone out, if it was going to. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
const newSecret = () => `gpet_${randomBytes(32).toString("base64url")}`;
const withoutEmail = (body: Record<string, unknown>) => ({ ...body, email: "" });

describe.skipIf(!databaseUrl)("email verification and password reset (real database, fake Resend)", () => {
  let app: Express;
  let prisma: PrismaClient;

  const signup = (email: string, body: object = {}) =>
    request(app)
      .post("/v1/portal/signup")
      .send({ tenant_name: `workspace of ${email}`, email, password: PASSWORD, ...body });
  const login = (email: string, password = PASSWORD) => request(app).post("/v1/portal/login").send({ email, password });
  const verify = (token: string, password = PASSWORD) =>
    request(app).post("/v1/portal/verify-email").send({ token, password });
  const resetPassword = (token: string, password: string) =>
    request(app).post("/v1/portal/password-reset/confirm").send({ token, password });

  /** The `count`th email to `email`, once it has gone out. */
  async function emailTo(email: string, count = 1) {
    await vi.waitFor(() => expect(resend.to(email)).toHaveLength(count));
    return resend.to(email)[count - 1];
  }

  /** An account made the way older accounts were: with a workspace, and `verified` as the migration left it. */
  async function seedAccount(label: string, verified: boolean) {
    const email = address(label);
    const tenant = await prisma.tenant.create({
      data: { id: `email-${label}-${run}`, name: workspace(label) },
    });
    const user = await prisma.portalUser.create({
      data: {
        email,
        passwordHash: await bcrypt.hash(PASSWORD, 4),
        emailVerifiedAt: verified ? new Date("2026-01-01T00:00:00Z") : null,
      },
    });
    await prisma.tenantMembership.create({
      data: { tenantId: tenant.id, userId: user.id, role: MembershipRole.ADMIN },
    });
    return { email, user, tenant };
  }

  async function storeToken(userId: string, purpose: EmailTokenPurpose, expiresAt: Date) {
    const secret = newSecret();
    await prisma.emailToken.create({ data: { userId, purpose, tokenHash: sha256Hex(secret), expiresAt } });
    return secret;
  }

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
      await prisma.$disconnect();
    }
    vi.unstubAllGlobals();
  });

  it("a new account signs no one in, cannot use its password until it confirms, and the link signs it in once", async () => {
    const email = address("new");
    const created = await signup(email, { return_to: CONSENT_PATH });
    expect(created.status, JSON.stringify(created.body)).toBe(202);
    expect(created.body).toEqual({ status: "verification_sent", email });
    expect(cookieValue(created, "gp_session")).toBeUndefined();
    const user = await prisma.portalUser.findUniqueOrThrow({ where: { email } });
    expect(user.emailVerifiedAt).toBeNull();

    const sent = await emailTo(email);
    expect(sent).toMatchObject({
      from: "Gatepoint <noreply@mail.example.test>",
      subject: "Confirm your email address",
      authorization: "Bearer re_test_key",
    });
    expect(sent.text).toContain(`${WEB_APP_URL}/verify-email#token=gpet_`);
    const token = tokenIn(sent.text);
    // Only the hash is stored.
    const stored = await prisma.emailToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(stored).toMatchObject({ purpose: "VERIFY_EMAIL", tokenHash: sha256Hex(token), usedAt: null });

    const early = await login(email);
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe("email_not_verified");
    expect(cookieValue(early, "gp_session")).toBeUndefined();
    // A wrong password gets the answer anyone gets, not a hint that the account is unconfirmed.
    const wrong = await login(email, "not-the-password");
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe("invalid_credentials");

    // Opening the link is not enough: someone who signed up with another person's address, and a
    // password of their own, does not get a confirmed account when that person clicks.
    const notTheirs = await verify(token, "the-mailbox-owner-guess");
    expect(notTheirs.status).toBe(401);
    expect(notTheirs.body.error.code).toBe("invalid_credentials");
    expect(cookieValue(notTheirs, "gp_session")).toBeUndefined();
    expect((await prisma.portalUser.findUniqueOrThrow({ where: { email } })).emailVerifiedAt).toBeNull();

    // The refused try did not spend the link.
    const verified = await verify(token);
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    expect(verified.body).toMatchObject({
      email,
      user_id: user.id,
      tenant_name: `workspace of ${email}`,
      role: "ADMIN",
      return_to: CONSENT_PATH,
    });
    expect(cookieValue(verified, "gp_session")).toBeDefined();
    expect((await prisma.portalUser.findUniqueOrThrow({ where: { email } })).emailVerifiedAt).not.toBeNull();
    expect((await login(email)).status).toBe(200);

    const reused = await verify(token);
    expect(reused.status).toBe(400);
    expect(reused.body.error.code).toBe("email_link_invalid");
    expect(cookieValue(reused, "gp_session")).toBeUndefined();
  });

  it("refuses an expired link, a password-reset link, and a malformed one, and confirms nothing", async () => {
    const { user } = await seedAccount("expired", false);
    const expired = await storeToken(user.id, "VERIFY_EMAIL", new Date(Date.now() - 1000));
    const forReset = await storeToken(user.id, "RESET_PASSWORD", new Date(Date.now() + 60_000));

    for (const token of [expired, forReset, "gpet_short", newSecret()]) {
      const response = await verify(token);
      expect(response.status, token).toBe(400);
      expect(response.body.error.code).toBe("email_link_invalid");
    }
    expect((await prisma.portalUser.findUniqueOrThrow({ where: { id: user.id } })).emailVerifiedAt).toBeNull();
    // The reset link was not spent by being tried as a confirmation link.
    expect((await resetPassword(forReset, "another-long-password")).status).toBe(204);
  });

  it("accounts from before email verification keep signing in with their password", async () => {
    const { email, tenant } = await seedAccount("legacy", true);
    const response = await login(email);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.tenant_id).toBe(tenant.id);
    await settle();
    expect(resend.to(email)).toHaveLength(0);
  });

  it("sign-up with an address that has an account answers as for a new one, and emails a reset link instead", async () => {
    const existing = await seedAccount("taken", true);
    const fresh = address("fresh");

    const forFresh = await signup(fresh);
    const forExisting = await signup(existing.email, { tenant_name: workspace("taken-again") });
    expect(forFresh.status).toBe(202);
    expect(forExisting.status).toBe(202);
    expect(withoutEmail(forExisting.body)).toEqual(withoutEmail(forFresh.body));

    expect((await emailTo(fresh)).subject).toBe("Confirm your email address");
    const notice = await emailTo(existing.email);
    expect(notice.subject).toBe("You already have a Gatepoint account");
    expect(notice.text).toContain(`${WEB_APP_URL}/reset-password#token=gpet_`);
    // Nothing changed for the account: no second one, no new workspace, and its password still works.
    expect(await prisma.portalUser.count({ where: { email: existing.email } })).toBe(1);
    expect(await prisma.tenant.count({ where: { name: workspace("taken-again") } })).toBe(0);
    expect((await login(existing.email)).status).toBe(200);

    // A taken workspace name is refused the same way for both addresses.
    const nameForNew = await signup(address("fresh2"), { tenant_name: existing.tenant.name });
    const nameForExisting = await signup(existing.email, { tenant_name: existing.tenant.name });
    expect(nameForNew.status).toBe(409);
    expect(nameForExisting.body).toEqual(nameForNew.body);
  });

  it("resend sends a new link only to an unconfirmed account, answers the same for every address, and using one link ends the other", async () => {
    const unconfirmed = address("resend");
    expect((await signup(unconfirmed)).status).toBe(202);
    const first = await emailTo(unconfirmed);
    const confirmed = await seedAccount("resend-confirmed", true);
    const unknown = address("resend-nobody");

    const answers: unknown[] = [];
    for (const email of [unconfirmed, confirmed.email, unknown]) {
      const response = await request(app).post("/v1/portal/verify-email/resend").send({ email });
      expect(response.status).toBe(202);
      expect(response.body).toEqual({ status: "verification_sent", email });
      answers.push(withoutEmail(response.body));
    }
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);

    const second = await emailTo(unconfirmed, 2);
    await settle();
    expect(resend.to(confirmed.email)).toHaveLength(0);
    expect(resend.to(unknown)).toHaveLength(0);

    // Asking again did not end the first link (someone asking on the owner's behalf cannot cancel
    // it), but using one ends the other.
    expect((await verify(tokenIn(second.text))).status).toBe(200);
    expect((await verify(tokenIn(first.text))).status).toBe(400);
  });

  it("password reset answers the same for any address; its link sets the password, confirms the address and ends sessions", async () => {
    const { email, user, tenant } = await seedAccount("reset", false);
    const { token: oldSession } = await createPortalSession({ tenantId: tenant.id, userId: user.id, role: "ADMIN" });
    const pendingConfirmation = await storeToken(user.id, "VERIFY_EMAIL", new Date(Date.now() + 60_000));
    const unknown = address("reset-nobody");

    const forAccount = await request(app).post("/v1/portal/password-reset").send({ email });
    const forNobody = await request(app).post("/v1/portal/password-reset").send({ email: unknown });
    expect(forAccount.status).toBe(202);
    expect(forNobody.status).toBe(202);
    expect(withoutEmail(forAccount.body)).toEqual(withoutEmail(forNobody.body));

    const sent = await emailTo(email);
    expect(sent.subject).toBe("Reset your Gatepoint password");
    expect(sent.text).toContain(`${WEB_APP_URL}/reset-password#token=gpet_`);
    await settle();
    expect(resend.to(unknown)).toHaveLength(0);

    const token = tokenIn(sent.text);
    const tooShort = await resetPassword(token, "short");
    expect(tooShort.status).toBe(400);
    expect((await resetPassword(token, "a-new-long-password")).status).toBe(204);

    expect((await login(email)).status).toBe(401);
    expect((await login(email, "a-new-long-password")).status).toBe(200);
    const after = await prisma.portalUser.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.emailVerifiedAt).not.toBeNull();
    const session = await prisma.portalSession.findUniqueOrThrow({ where: { tokenHash: sha256Hex(oldSession) } });
    expect(session.revokedAt).not.toBeNull();

    const reused = await resetPassword(token, "yet-another-password");
    expect(reused.status).toBe(400);
    expect(reused.body.error.code).toBe("email_link_invalid");
    // The reset ended the account's other open links too.
    expect((await verify(pendingConfirmation, "a-new-long-password")).status).toBe(400);
  });

  it(`sends an account at most ${MAX_LINKS_PER_HOUR} links of a kind an hour`, async () => {
    const { email } = await seedAccount("limit", true);
    const ask = () => request(app).post("/v1/portal/password-reset").send({ email }).expect(202);

    for (let sent = 1; sent <= MAX_LINKS_PER_HOUR; sent += 1) {
      await ask();
      await emailTo(email, sent);
    }
    await ask();
    await ask();
    await settle();
    expect(resend.to(email)).toHaveLength(MAX_LINKS_PER_HOUR);
    // Each link works until one of them is used.
    const links = resend.to(email).map((sent) => tokenIn(sent.text));
    expect((await resetPassword(links[0], "a-new-long-password")).status).toBe(204);
    expect((await resetPassword(links[links.length - 1], "another-long-password")).status).toBe(400);
  });
});
