// POST /v1/portal/logout against a real Postgres: a signed-in browser (gp_session cookie plus the
// gp_csrf double-submit cookie) signs out, and the server has revoked the session by the time it
// answers 204, so the old cookie is refused afterwards (the web app relies on that: it shows "signed
// out" only once it gets the 204).
//
// Negative cases: a logout without the CSRF header is refused (403) and the session keeps working; a
// logout without a cookie is 401; when the database fails to revoke, the answer is 500, the cookies are
// not cleared and the session is still live (so the UI can offer a retry); logging out twice with the
// same cookie is still a clean 204.
import { randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { cleanupTenants, useTestDatabase } from "../test/db";

const databaseUrl = useTestDatabase();
const { createApp } = await import("../app");
const sessionModule = await import("../utils/session");

describe.skipIf(!databaseUrl)("portal logout (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  const tenantIds: string[] = [];
  const password = `pw-${randomBytes(8).toString("hex")}`;
  const email = `logout-${randomBytes(4).toString("hex")}@example.test`;

  const setCookies = (response: request.Response) => ([] as string[]).concat(response.headers["set-cookie"] ?? []);
  const cookieValue = (response: request.Response, name: string) => {
    const line = setCookies(response).find((cookie) => cookie.startsWith(`${name}=`));
    return line?.split(";")[0].slice(name.length + 1) ?? "";
  };

  /** A fresh browser session: the cookies a login sets, as the Cookie header and the CSRF token. */
  async function signIn() {
    const response = await request(app).post("/v1/portal/login").send({ email, password });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const session = cookieValue(response, "gp_session");
    const csrf = cookieValue(response, "gp_csrf");
    expect(session).not.toBe("");
    expect(csrf).not.toBe("");
    return { cookie: `gp_session=${session}; gp_csrf=${csrf}`, csrf };
  }

  const whoAmI = (cookie: string) => request(app).get("/v1/dashboard/tenant").set("Cookie", cookie);
  const logout = (cookie: string, csrf?: string) => {
    const req = request(app).post("/v1/portal/logout").set("Cookie", cookie);
    return csrf ? req.set("X-CSRF-Token", csrf) : req;
  };

  beforeAll(async () => {
    app = createApp();
    ({ prisma } = await import("../prisma"));
    const signup = await request(app)
      .post("/v1/portal/signup")
      .send({ tenant_name: `logout-${randomBytes(3).toString("hex")}`, email, password });
    expect(signup.status, JSON.stringify(signup.body)).toBe(201);
    tenantIds.push(signup.body.tenant_id);
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, tenantIds);
      await prisma.$disconnect();
    }
  });

  it("answers 204, clears both cookies and the old cookie is refused afterwards", async () => {
    const { cookie, csrf } = await signIn();
    expect((await whoAmI(cookie)).status).toBe(200);

    const response = await logout(cookie, csrf);
    expect(response.status).toBe(204);
    const cleared = setCookies(response);
    expect(cleared.some((line) => /^gp_session=;/.test(line))).toBe(true);
    expect(cleared.some((line) => /^gp_csrf=;/.test(line))).toBe(true);

    const after = await whoAmI(cookie);
    expect(after.status).toBe(401);
    expect(after.body.error.code).toBe("unauthorized");
  });

  it("does not end the user's other sessions", async () => {
    const first = await signIn();
    const second = await signIn();

    expect((await logout(first.cookie, first.csrf)).status).toBe(204);

    expect((await whoAmI(first.cookie)).status).toBe(401);
    expect((await whoAmI(second.cookie)).status).toBe(200);
  });

  it("is a clean 204 when the same cookie logs out twice", async () => {
    const { cookie, csrf } = await signIn();
    expect((await logout(cookie, csrf)).status).toBe(204);
    expect((await logout(cookie, csrf)).status).toBe(204);
  });

  it("refuses a logout without the CSRF header (403) and leaves the session working", async () => {
    const { cookie } = await signIn();

    const response = await logout(cookie);
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("csrf_failed");
    expect(setCookies(response).some((line) => /^gp_session=;/.test(line))).toBe(false);
    expect((await whoAmI(cookie)).status).toBe(200);
  });

  it("answers 401 when there is no session cookie", async () => {
    const response = await request(app).post("/v1/portal/logout").send({});
    expect(response.status).toBe(401);
  });

  it("answers 500 and keeps the cookies and the session when the revoke fails", async () => {
    const { cookie, csrf } = await signIn();
    // Spy on the module the route imports from (prisma's own client methods cannot be restored cleanly).
    vi.spyOn(sessionModule, "revokePortalSession").mockRejectedValueOnce(new Error("database unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await logout(cookie, csrf);
    expect(response.status).toBe(500);
    expect(setCookies(response).some((line) => /^gp_session=;/.test(line))).toBe(false);

    vi.restoreAllMocks();
    expect((await whoAmI(cookie)).status).toBe(200);
    // A retry once the database is back succeeds.
    expect((await logout(cookie, csrf)).status).toBe(204);
    expect((await whoAmI(cookie)).status).toBe(401);
  });
});
