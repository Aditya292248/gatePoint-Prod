// return_to on portal signup and login: the web app sends where it wants to go after signing in
// (e.g. back to the MCP consent screen), and the gateway echoes it only when it is a same-origin
// relative path. Negative cases: absolute, protocol-relative and backslash paths are refused
// with 400 before any account or session is created.
import { randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, useTestDatabase } from "../test/db";

const databaseUrl = useTestDatabase();
const { createApp } = await import("../app");

const CONSENT_PATH = "/connect/consent?request=req-123";
const UNSAFE = [
  ["an absolute URL", "https://evil.example/"],
  ["a protocol-relative URL", "//evil.example"],
  ["a backslash path", "/\\evil.example"],
  ["a path without a leading slash", "evil.example"],
] as const;

describe.skipIf(!databaseUrl)("portal signup and login return_to (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  const tenantIds: string[] = [];
  const password = `pw-${randomBytes(8).toString("hex")}`;
  const email = `return-to-${randomBytes(4).toString("hex")}@example.test`;

  const sessionCookie = (response: request.Response) =>
    ([] as string[]).concat(response.headers["set-cookie"] ?? []).find((cookie) => cookie.startsWith("gp_session="));

  beforeAll(async () => {
    app = createApp();
    ({ prisma } = await import("../prisma"));
    const signup = await request(app)
      .post("/v1/portal/signup")
      .send({ tenant_name: `return-to-${randomBytes(3).toString("hex")}`, email, password, return_to: CONSENT_PATH });
    expect(signup.status, JSON.stringify(signup.body)).toBe(201);
    expect(signup.body.return_to).toBe(CONSENT_PATH);
    tenantIds.push(signup.body.tenant_id);
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, tenantIds);
      await prisma.$disconnect();
    }
  });

  it("echoes a safe return_to on login, normalized", async () => {
    const response = await request(app).post("/v1/portal/login").send({ email, password, return_to: "/a/../home?x=1" });
    expect(response.status).toBe(200);
    expect(response.body.return_to).toBe("/home?x=1");
    expect(sessionCookie(response)).toBeDefined();
  });

  it("omits return_to when none was sent", async () => {
    const response = await request(app).post("/v1/portal/login").send({ email, password });
    expect(response.status).toBe(200);
    expect(response.body).not.toHaveProperty("return_to");
  });

  it.each(UNSAFE)("login refuses %s with 400 and sets no session", async (_name, returnTo) => {
    const response = await request(app).post("/v1/portal/login").send({ email, password, return_to: returnTo });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("invalid_request");
    expect(sessionCookie(response)).toBeUndefined();
  });

  it.each(UNSAFE)("signup refuses %s with 400 and creates no account", async (_name, returnTo) => {
    const newEmail = `return-to-bad-${randomBytes(4).toString("hex")}@example.test`;
    const response = await request(app)
      .post("/v1/portal/signup")
      .send({ tenant_name: "return-to-bad", email: newEmail, password, return_to: returnTo });
    expect(response.status).toBe(400);
    expect(sessionCookie(response)).toBeUndefined();
    expect(await prisma.portalUser.count({ where: { email: newEmail } })).toBe(0);
  });

  it("signup with a taken workspace name answers 409 tenant_exists and creates no account", async () => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantIds[0] } });
    const newEmail = `taken-name-${randomBytes(4).toString("hex")}@example.test`;
    const response = await request(app)
      .post("/v1/portal/signup")
      .send({ tenant_name: tenant.name, email: newEmail, password });
    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(response.body.error.code).toBe("tenant_exists");
    expect(sessionCookie(response)).toBeUndefined();
    expect(await prisma.portalUser.count({ where: { email: newEmail } })).toBe(0);
  });
});
