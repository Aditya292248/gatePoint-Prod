import type { Express } from "express";
import request from "supertest";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { AppOptions } from "./app";
import { createLogger } from "./lib/logger";

// The routes validate env at import time; these placeholders only let the modules load.
// No test here opens a database connection or listens on a port: /readyz gets a stub
// checkDb, and the other requests never reach a query.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";

let createApp: (options?: AppOptions) => Express;

beforeAll(async () => {
  ({ createApp } = await import("./app"));
}, 30_000);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("health endpoints", () => {
  it("GET /healthz returns 200 without calling the database", async () => {
    const checkDb = vi.fn(() => Promise.resolve());
    const response = await request(createApp({ checkDb })).get("/healthz");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
    expect(checkDb).not.toHaveBeenCalled();
  });

  it("GET /readyz returns 503 not_ready when the database check fails", async () => {
    const app = createApp({ checkDb: () => Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:5432")) });
    const response = await request(app).get("/readyz");

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: "not_ready" });
  });

  it("GET /readyz returns 200 ready when the database check resolves", async () => {
    const response = await request(createApp({ checkDb: () => Promise.resolve() })).get("/readyz");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ready" });
  });

  it("GET /readyz returns 503 once the server is shutting down, without checking the database", async () => {
    const checkDb = vi.fn(() => Promise.resolve());
    const response = await request(createApp({ checkDb, isShuttingDown: () => true })).get("/readyz");

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: "not_ready" });
    expect(checkDb).not.toHaveBeenCalled();
  });

  it("GET /health still returns 200 { status: ok }", async () => {
    const response = await request(createApp()).get("/health");

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("health endpoints are outside the rate limiters", async () => {
    const app = createApp({ checkDb: () => Promise.resolve() });

    for (const path of ["/health", "/healthz", "/readyz"]) {
      const response = await request(app).get(path);
      expect(response.headers["ratelimit"]).toBeUndefined();
    }

    // Control: a rate-limited path does carry the header. The empty body fails schema
    // validation before any database query.
    const login = await request(app).post("/v1/portal/login").send({});
    expect(login.headers["ratelimit"]).toBeDefined();
  });
});

describe("app shell", () => {
  it("answers unknown routes with the same 404 body as before", async () => {
    const response = await request(createApp()).get("/v1/does-not-exist");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: { code: "not_found", message: "Not Found" } });
  });

  // The advisory /v1/call path, the dashboard policy test runner, the signed-agent SDK API
  // (registration, challenge/response, certificates, policy read, key management) and the
  // tenant API keys it used were deleted. A request that used to reach authenticateAgent,
  // the tenant API key check or the role guard now gets the plain 404.
  it.each([
    ["POST", "/v1/call"],
    ["POST", "/v1/call/complete"],
    ["POST", "/v1/dashboard/tests/evaluate"],
    ["GET", "/v1/dashboard/tests"],
    ["POST", "/v1/agents/register"],
    ["POST", "/v1/auth/challenge"],
    ["POST", "/v1/auth/verify"],
    ["POST", "/v1/auth/certificate"],
    ["GET", "/v1/policies"],
    ["GET", "/v1/agent/keys"],
    ["POST", "/v1/agent/keys/key-1/revoke"],
    ["POST", "/v1/dashboard/agent-setup"],
    ["POST", "/v1/dashboard/tenant/api-key"],
    ["DELETE", "/v1/dashboard/tenant/api-key"],
  ] as const)("answers the removed %s %s with 404", async (method, path) => {
    const app = createApp();
    const response =
      method === "POST"
        ? await request(app)
            .post(path)
            .set("Authorization", "Bearer not-a-real-token")
            .send({ tenant_id: "tenant-1", agent_id: "agent-1", tool_id: "tool" })
        : await request(app)
            [method === "DELETE" ? "delete" : "get"](path)
            .set("Authorization", "Bearer not-a-real-token");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: { code: "not_found", message: "Not Found" } });
  });

  it("echoes a safe incoming X-Request-Id", async () => {
    const response = await request(createApp()).get("/healthz").set("X-Request-Id", "trace-abc.123:4");

    expect(response.headers["x-request-id"]).toBe("trace-abc.123:4");
  });

  it("replaces a missing or unsafe X-Request-Id with a generated UUID", async () => {
    const app = createApp();
    const missing = await request(app).get("/healthz");
    const unsafe = await request(app).get("/healthz").set("X-Request-Id", "evil value\twith spaces");
    const tooLong = await request(app).get("/healthz").set("X-Request-Id", "a".repeat(65));

    expect(missing.headers["x-request-id"]).toMatch(UUID);
    expect(unsafe.headers["x-request-id"]).toMatch(UUID);
    expect(tooLong.headers["x-request-id"]).toMatch(UUID);
  });
});

describe("request logging", () => {
  type LogRecord = {
    level: number;
    msg: string;
    route?: string;
    responseTime?: number;
    req: { id: string; method: string; url: string; headers: Record<string, string> };
    res: { statusCode: number };
  };

  function captureLogs() {
    const lines: string[] = [];
    const logger = createLogger({ level: "debug", destination: { write: (line: string) => lines.push(line) } });
    return { logger, records: () => lines.map((line) => JSON.parse(line) as LogRecord) };
  }

  it("logs method, route, status and duration with the request id", async () => {
    const { logger, records } = captureLogs();
    await request(createApp({ logger })).get("/v1/does-not-exist").set("X-Request-Id", "req-1");

    await vi.waitFor(() => expect(records()).toHaveLength(1));
    const [record] = records();
    expect(record).toMatchObject({
      level: 40, // warn, for a 4xx
      req: { id: "req-1", method: "GET", url: "/v1/does-not-exist" },
      res: { statusCode: 404 },
    });
    expect(record.responseTime).toEqual(expect.any(Number));
  });

  it("records the matched route pattern", async () => {
    const { logger, records } = captureLogs();
    await request(createApp({ logger })).get("/healthz");

    await vi.waitFor(() => expect(records()).toHaveLength(1));
    expect(records()[0]).toMatchObject({ route: "/healthz", msg: "GET /healthz 200" });
  });

  it("redacts credential headers", async () => {
    const { logger, records } = captureLogs();
    const secrets = {
      Authorization: "Bearer secret-bearer",
      Cookie: "gp_session=secret-session",
      "X-Root-Admin-Token": "secret-root",
      "X-Tenant-Api-Key": "secret-api-key",
      "X-CSRF-Token": "secret-csrf",
      "X-Gatepoint-Signature": "secret-signature",
      "X-Conduit-Signature": "secret-legacy-signature",
    };

    await request(createApp({ logger })).get("/healthz").set(secrets);

    await vi.waitFor(() => expect(records()).toHaveLength(1));
    const logged = JSON.stringify(records());
    for (const value of Object.values(secrets)) {
      expect(logged).not.toContain(value);
    }
    expect(records()[0].req.headers).toMatchObject({
      authorization: "[REDACTED]",
      cookie: "[REDACTED]",
      "x-root-admin-token": "[REDACTED]",
      "x-tenant-api-key": "[REDACTED]",
      "x-csrf-token": "[REDACTED]",
      "x-gatepoint-signature": "[REDACTED]",
      "x-conduit-signature": "[REDACTED]",
    });
  });
});
