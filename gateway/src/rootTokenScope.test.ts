import type { Express } from "express";
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";

// index.ts validates env at import time; these placeholders only let the module load.
// The requests below are rejected or validated before any database query runs.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET ??= "test-jwt-secret";
process.env.ROOT_ADMIN_TOKEN = "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";
delete process.env.ROOT_ADMIN_ALLOWED_IPS;

const ROOT_TOKEN = "test-root-admin-token";

let app: Express;

beforeAll(async () => {
  ({ app } = (await import("./index")) as { app: Express });
}, 30_000);

describe("root admin token scoping", () => {
  it("rejects a root-token dashboard request without X-Gatepoint-Tenant with 400 tenant_required", async () => {
    const response = await request(app).get("/v1/dashboard/agents").set("X-Root-Admin-Token", ROOT_TOKEN);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("tenant_required");
  });

  it("rejects root-token audit log reads without X-Gatepoint-Tenant", async () => {
    const response = await request(app).get("/v1/audit-logs").set("X-Root-Admin-Token", ROOT_TOKEN);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("tenant_required");
  });

  it("lets POST /v1/tenants through the root check without the tenant header", async () => {
    // An empty body fails schema validation, which only runs after authentication passed.
    const response = await request(app).post("/v1/tenants").set("X-Root-Admin-Token", ROOT_TOKEN).send({});

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("invalid_request");
  });
});
