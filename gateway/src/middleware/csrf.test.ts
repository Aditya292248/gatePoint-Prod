import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { HttpError } from "../lib/errors";
import { readCookie } from "../utils/sessionCookie";
import { csrfProtection, isCsrfValid } from "./csrf";

// Mirrors authenticateRootAdmin: header credential wins, otherwise the session cookie.
function fakeAuth(req: Request, _res: Response, next: NextFunction) {
  const portalReq = req as Request & { portalAuth?: { via: "cookie" | "header" } };
  if (req.header("x-root-admin-token")) {
    portalReq.portalAuth = { via: "header" };
  } else if (readCookie(req, "gp_session")) {
    portalReq.portalAuth = { via: "cookie" };
  } else {
    next(new HttpError(401, "unauthorized", "Not signed in."));
    return;
  }
  next();
}

function buildApp() {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.get("/v1/dashboard/agents", fakeAuth, csrfProtection, (_req, res) => {
    res.json({ ok: true });
  });
  app.post("/v1/dashboard/tool-calls/:id/approve", fakeAuth, csrfProtection, (_req, res) => {
    res.json({ ok: true });
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    res.status(500).json({ error: { code: "internal_server_error" } });
  });
  return app;
}

const CSRF = "a".repeat(43);
const COOKIES = `gp_session=session-token; gp_csrf=${CSRF}`;
const APPROVE = "/v1/dashboard/tool-calls/call-1/approve";

describe("csrfProtection", () => {
  it("rejects a cookie-authenticated POST without X-CSRF-Token with 403 csrf_failed", async () => {
    const res = await request(buildApp()).post(APPROVE).set("Cookie", COOKIES).send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("csrf_failed");
  });

  it("rejects a cookie-authenticated POST with a wrong X-CSRF-Token with 403", async () => {
    const res = await request(buildApp())
      .post(APPROVE)
      .set("Cookie", COOKIES)
      .set("X-CSRF-Token", "b".repeat(43))
      .send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("csrf_failed");
  });

  it("rejects a cookie-authenticated POST when the gp_csrf cookie is missing", async () => {
    const res = await request(buildApp())
      .post(APPROVE)
      .set("Cookie", "gp_session=session-token")
      .set("X-CSRF-Token", CSRF)
      .send({});
    expect(res.status).toBe(403);
  });

  it("rejects a token that differs only in multi-byte characters without throwing", async () => {
    const res = await request(buildApp())
      .post(APPROVE)
      .set("Cookie", COOKIES)
      .set("X-CSRF-Token", `${"a".repeat(42)}é`)
      .send({});
    expect(res.status).toBe(403);
  });

  it("passes a cookie-authenticated POST with the matching X-CSRF-Token", async () => {
    const res = await request(buildApp())
      .post(APPROVE)
      .set("Cookie", COOKIES)
      .set("X-CSRF-Token", CSRF)
      .send({});
    expect(res.status).toBe(200);
  });

  it("exempts header-authenticated (root token / PAT) POSTs", async () => {
    const res = await request(buildApp())
      .post(APPROVE)
      .set("X-Root-Admin-Token", "pat_example")
      .send({});
    expect(res.status).toBe(200);
  });

  it("exempts a header-authenticated POST even when session cookies are also present", async () => {
    const res = await request(buildApp())
      .post(APPROVE)
      .set("Cookie", COOKIES)
      .set("X-Root-Admin-Token", "pat_example")
      .send({});
    expect(res.status).toBe(200);
  });

  it("does not require a CSRF token on cookie-authenticated GETs", async () => {
    const res = await request(buildApp()).get("/v1/dashboard/agents").set("Cookie", COOKIES);
    expect(res.status).toBe(200);
  });
});

describe("isCsrfValid", () => {
  it.each(["PUT", "PATCH", "DELETE", "post"])("requires the token for cookie-auth %s", (method) => {
    expect(isCsrfValid({ method, transport: "cookie", cookieToken: CSRF, headerToken: undefined })).toBe(false);
    expect(isCsrfValid({ method, transport: "cookie", cookieToken: CSRF, headerToken: CSRF })).toBe(true);
  });

  it("allows safe methods without a token", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(isCsrfValid({ method, transport: "cookie", cookieToken: undefined, headerToken: undefined })).toBe(true);
    }
  });
});
