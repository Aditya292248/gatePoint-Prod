import type { Express } from "express";
import request from "supertest";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { logAuditEventAsync } from "./services/auditLog";

vi.mock("./services/auditLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./services/auditLog")>()),
  logAuditEventAsync: vi.fn(),
}));

// The routes validate env at import time; these placeholders only let the modules load.
// The requests below are rejected or validated before any database query runs.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET ??= "test-jwt-secret";
process.env.ROOT_ADMIN_TOKEN = "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";
// Empty, not deleted, so a value in a local gateway/.env cannot come back (empty means no allowlist).
process.env.ROOT_ADMIN_ALLOWED_IPS = "";

const ROOT_TOKEN = "test-root-admin-token";

let app: Express;

beforeAll(async () => {
  const { createApp } = await import("./app");
  app = createApp();
}, 30_000);

beforeEach(() => {
  vi.mocked(logAuditEventAsync).mockClear();
});

describe("root admin token scoping", () => {
  it("rejects a root-token dashboard request without X-Gatepoint-Tenant with 400 tenant_required", async () => {
    const response = await request(app).get("/v1/dashboard/agents").set("X-Root-Admin-Token", ROOT_TOKEN);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("tenant_required");
    expect(logAuditEventAsync).toHaveBeenCalledWith(
      "root_token.denied",
      expect.objectContaining({ success: false, errorCode: "tenant_required" }),
      expect.anything(),
    );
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
    expect(logAuditEventAsync).toHaveBeenCalledWith(
      "root_token.used",
      expect.objectContaining({
        tenantId: "system",
        success: true,
        metadata: { method: "POST", route: "/v1/tenants" },
      }),
      expect.anything(),
    );
  });
});
