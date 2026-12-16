// POST /v1/tenants and GET /v1/dashboard/tenant against a real Postgres, after the tenant API keys
// were removed (nothing authenticated with them once the signed-agent SDK was gone).
//
// Negative cases: an ADMIN of the tenant gets 404 from POST and DELETE /v1/dashboard/tenant/api-key;
// POST /v1/tenants answers without an api_key and refuses the old api_key_name and expires_in_days
// fields with 400.
import { randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ROOT_TOKEN, cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");

describe.skipIf(!databaseUrl)("tenants without API keys (real database)", () => {
  let prisma: PrismaClient;
  let seeded: SeededTenant;
  const createdTenantId = `tenant-nokey-${randomBytes(4).toString("hex")}`;
  const app: Express = createApp({ logger: createLogger({ level: "silent" }) });

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    seeded = await seedTenant(prisma, "nokey");
  });

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [seeded?.tenantId, createdTenantId, `${createdTenantId}-race`].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("answers 404 to an ADMIN on the removed tenant API key routes", async () => {
    const admin = { "X-Root-Admin-Token": seeded.tokens.admin };

    const issue = await request(app).post("/v1/dashboard/tenant/api-key").set(admin).send({});
    const revoke = await request(app).delete("/v1/dashboard/tenant/api-key").set(admin);

    for (const response of [issue, revoke]) {
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: { code: "not_found", message: "Not Found" } });
    }
  });

  it.each(["admin", "reviewer", "viewer"] as const)(
    "returns only the tenant's id and name and the caller's %s role and user id from GET /v1/dashboard/tenant",
    async (role) => {
      const response = await request(app).get("/v1/dashboard/tenant").set("X-Root-Admin-Token", seeded.tokens[role]);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        tenant: { id: seeded.tenantId, name: seeded.tenantName },
        role: role.toUpperCase(),
        user_id: seeded.userIds[role],
      });
    },
  );

  it("creates a tenant without issuing an API key", async () => {
    const response = await request(app)
      .post("/v1/tenants")
      .set("X-Root-Admin-Token", ROOT_TOKEN)
      .send({ tenant_id: createdTenantId, name: `No key ${createdTenantId}` });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({ tenant_id: createdTenantId, name: `No key ${createdTenantId}` });
    expect(await prisma.ruleGridCell.count({ where: { tenantId: createdTenantId } })).toBeGreaterThan(0);
  });

  it("answers 409 to all but one of several concurrent creates of the same tenant", async () => {
    const tenantId = `${createdTenantId}-race`;
    const create = () =>
      request(app)
        .post("/v1/tenants")
        .set("X-Root-Admin-Token", ROOT_TOKEN)
        .send({ tenant_id: tenantId, name: `Race ${tenantId}` });

    const responses = await Promise.all(Array.from({ length: 4 }, create));

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409, 409, 409]);
    expect((await create()).body.error.code).toBe("tenant_exists");
  });

  it("answers 409 to a new tenant with another tenant's name", async () => {
    const response = await request(app)
      .post("/v1/tenants")
      .set("X-Root-Admin-Token", ROOT_TOKEN)
      .send({ tenant_id: `${createdTenantId}-dup`, name: seeded.tenantName });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("tenant_exists");
  });

  it.each([{ api_key_name: "default" }, { expires_in_days: 30 }])(
    "refuses the removed key field %o on POST /v1/tenants with 400",
    async (field) => {
      const response = await request(app)
        .post("/v1/tenants")
        .set("X-Root-Admin-Token", ROOT_TOKEN)
        .send({ tenant_id: `${createdTenantId}-x`, name: `Extra ${createdTenantId}`, ...field });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_request");
      expect(await prisma.tenant.findUnique({ where: { id: `${createdTenantId}-x` } })).toBeNull();
    },
  );
});
