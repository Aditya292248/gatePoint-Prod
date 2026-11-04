import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createRateLimiter } from "./rateLimits";

function buildApp(limit: number) {
  const app = express();
  app.use("/v1/portal/login", createRateLimiter({ limit }));
  app.post("/v1/portal/login", (_req, res) => {
    res.json({ ok: true });
  });
  app.post("/v1/portal/other", (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

describe("createRateLimiter", () => {
  it("allows 10 login requests per window and rejects the 11th with a 429 in the gateway error shape", async () => {
    const app = buildApp(10);

    for (let i = 0; i < 10; i += 1) {
      const res = await request(app).post("/v1/portal/login");
      expect(res.status).toBe(200);
    }

    const res = await request(app).post("/v1/portal/login");
    expect(res.status).toBe(429);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({
      error: {
        code: "rate_limited",
        message: "Too many requests. Try again later.",
        details: { retryAfterSeconds: expect.any(Number) },
      },
    });
    expect(res.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(res.body.error.details.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(res.headers["ratelimit-policy"]).toBeDefined();
  });

  it("does not count requests to routes it is not mounted on", async () => {
    const app = buildApp(1);

    expect((await request(app).post("/v1/portal/other")).status).toBe(200);
    expect((await request(app).post("/v1/portal/other")).status).toBe(200);
    expect((await request(app).post("/v1/portal/login")).status).toBe(200);
    expect((await request(app).post("/v1/portal/login")).status).toBe(429);
  });

  it("keeps separate counters per limiter instance", async () => {
    const app = express();
    app.use("/a", createRateLimiter({ limit: 1 }));
    app.use("/b", createRateLimiter({ limit: 1 }));
    app.get(["/a", "/b"], (_req, res) => {
      res.json({ ok: true });
    });

    expect((await request(app).get("/a")).status).toBe(200);
    expect((await request(app).get("/b")).status).toBe(200);
    expect((await request(app).get("/a")).status).toBe(429);
  });
});
