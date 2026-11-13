// "Sign in with Google" with GOOGLE_SIGNIN_FAKE=true and no Google client (tests, CI, the offline
// docker compose demo): /start goes straight to the callback, which signs in as the fixed fake
// identity. The state checks still apply. Negative case: fake mode never links by email, so an
// existing account with the fake identity's email is not signed in to.
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, useTestDatabase } from "../test/db";

process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";
process.env.GOOGLE_SIGNIN_FAKE = "true";
process.env.WEB_APP_URL = "http://web.test";
process.env.RATE_LIMIT_PORTAL_AUTH_PER_MIN = "1000";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { FAKE_GOOGLE_IDENTITY } = await import("./googleSignIn");

const BINDING_COOKIE = "gp_google_signin";

function cookieValue(response: request.Response, name: string): string | undefined {
  const cookie = ([] as string[])
    .concat(response.headers["set-cookie"] ?? [])
    .find((value) => value.startsWith(`${name}=`));
  return cookie?.split(";")[0].slice(name.length + 1) || undefined;
}

describe.skipIf(!databaseUrl)("Sign in with Google in fake mode (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;

  /** Removes the fake identity's user (by sub or email) and its workspaces. */
  async function removeFakeUser() {
    const users = await prisma.portalUser.findMany({
      where: { OR: [{ googleSub: FAKE_GOOGLE_IDENTITY.sub }, { email: FAKE_GOOGLE_IDENTITY.email }] },
      include: { memberships: true },
    });
    await cleanupTenants(
      prisma,
      users.flatMap((user) => user.memberships.map((m) => m.tenantId)),
    );
    await prisma.portalUser.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
  }

  beforeAll(async () => {
    app = createApp();
    ({ prisma } = await import("../prisma"));
  }, 60_000);

  beforeEach(removeFakeUser);

  afterAll(async () => {
    if (prisma) {
      await removeFakeUser();
      await prisma.$disconnect();
    }
  });

  async function fakeSignIn(query: Record<string, string> = {}) {
    const start = await request(app).get("/v1/portal/google/start").query(query);
    expect(start.status, JSON.stringify(start.body)).toBe(302);
    // Relative, so the browser stays on the origin it used; Google is never involved.
    const location = new URL(start.headers.location, "http://gateway.test");
    expect(start.headers.location.startsWith("/v1/portal/google/callback?")).toBe(true);
    const state = cookieValue(start, BINDING_COOKIE)!;
    expect(location.searchParams.get("state")).toBe(state);

    return request(app)
      .get(location.pathname)
      .query(Object.fromEntries(location.searchParams))
      .set("Cookie", `${BINDING_COOKIE}=${state}`);
  }

  it("signs in as the same fake Google user every time, with one workspace", async () => {
    const first = await fakeSignIn({ return_to: "/connect/consent?request=r1" });
    expect(first.status).toBe(302);
    expect(first.headers.location).toBe("http://web.test/connect/consent?request=r1");
    expect(cookieValue(first, "gp_session")).toBeDefined();

    const second = await fakeSignIn();
    expect(second.headers.location).toBe("http://web.test/dashboard");
    expect(cookieValue(second, "gp_session")).toBeDefined();

    const user = await prisma.portalUser.findUniqueOrThrow({
      where: { googleSub: FAKE_GOOGLE_IDENTITY.sub },
      include: { memberships: true },
    });
    expect(user).toMatchObject({ email: FAKE_GOOGLE_IDENTITY.email, passwordHash: null });
    expect(user.memberships).toHaveLength(1);
  });

  it("still requires the browser-bound state", async () => {
    const start = await request(app).get("/v1/portal/google/start");
    const location = new URL(start.headers.location, "http://gateway.test");
    const response = await request(app).get(location.pathname).query(Object.fromEntries(location.searchParams));
    expect(response.status).toBe(302);
    expect(new URL(response.headers.location).searchParams.get("google_error")).toBe("invalid_state");
    expect(cookieValue(response, "gp_session")).toBeUndefined();
  });

  it("does not link an existing account that has the fake identity's email", async () => {
    const signup = await request(app)
      .post("/v1/portal/signup")
      .send({
        tenant_name: `fake-email-owner-${Date.now()}`,
        email: FAKE_GOOGLE_IDENTITY.email,
        password: "correct-horse-battery",
      });
    expect(signup.status, JSON.stringify(signup.body)).toBe(201);

    const response = await fakeSignIn();
    expect(new URL(response.headers.location).searchParams.get("google_error")).toBe("account_conflict");
    expect(cookieValue(response, "gp_session")).toBeUndefined();
    const owner = await prisma.portalUser.findUniqueOrThrow({ where: { email: FAKE_GOOGLE_IDENTITY.email } });
    expect(owner.googleSub).toBeNull();
  });
});
