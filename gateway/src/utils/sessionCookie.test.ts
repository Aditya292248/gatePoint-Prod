import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import {
  buildPortalCookieOptions,
  clearPortalSessionCookies,
  setPortalSessionCookies,
} from "./sessionCookie";

describe("buildPortalCookieOptions", () => {
  it("sets HttpOnly, SameSite=Lax, Path=/ and Max-Age from the session expiry", () => {
    const now = 1_700_000_000_000;
    const options = buildPortalCookieOptions({
      httpOnly: true,
      secure: false,
      expiresAt: new Date(now + 24 * 60 * 60 * 1000),
      now,
    });
    expect(options).toEqual({
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      path: "/",
      maxAge: 24 * 60 * 60 * 1000,
    });
  });

  it("toggles Secure and never produces a negative Max-Age", () => {
    const now = Date.now();
    const options = buildPortalCookieOptions({ httpOnly: false, secure: true, expiresAt: new Date(now - 1000), now });
    expect(options.secure).toBe(true);
    expect(options.httpOnly).toBe(false);
    expect(options.maxAge).toBe(0);
  });
});

function buildApp(cookieSecure: boolean, trustProxy = false) {
  const app = express();
  app.set("trust proxy", trustProxy);
  app.post("/login", (req, res) => {
    setPortalSessionCookies(req, res, { token: "tok", expiresAt: new Date(Date.now() + 3600_000) }, cookieSecure);
    res.json({ ok: true });
  });
  app.post("/logout", (req, res) => {
    clearPortalSessionCookies(req, res, cookieSecure);
    res.status(204).send();
  });
  return app;
}

function cookieHeaders(res: request.Response): string[] {
  const raw = res.headers["set-cookie"] as unknown as string[] | string | undefined;
  return Array.isArray(raw) ? raw : raw ? [raw] : [];
}

describe("setPortalSessionCookies", () => {
  it("sets an HttpOnly gp_session and a readable gp_csrf, without Secure over plain http", async () => {
    const res = await request(buildApp(false)).post("/login");
    const [session, csrf] = cookieHeaders(res);
    expect(session).toMatch(/^gp_session=tok;/);
    // Max-Age is floored to seconds, so a slow run can see 3599.
    expect(session).toMatch(/Max-Age=(3599|3600);/);
    expect(session).toContain("HttpOnly");
    expect(session).toContain("SameSite=Lax");
    expect(session).toContain("Path=/");
    expect(session).not.toContain("Secure");
    expect(csrf).toMatch(/^gp_csrf=[A-Za-z0-9_-]{43};/);
    expect(csrf).not.toContain("HttpOnly");
    expect(csrf).toContain("SameSite=Lax");
  });

  it("adds Secure when COOKIE_SECURE is on", async () => {
    const res = await request(buildApp(true)).post("/login");
    for (const cookie of cookieHeaders(res)) {
      expect(cookie).toContain("Secure");
    }
  });

  it("adds Secure when the request arrived over HTTPS via a trusted proxy", async () => {
    const res = await request(buildApp(false, true)).post("/login").set("X-Forwarded-Proto", "https");
    for (const cookie of cookieHeaders(res)) {
      expect(cookie).toContain("Secure");
    }
  });

  it("clears both cookies on logout", async () => {
    const res = await request(buildApp(false)).post("/logout");
    const cookies = cookieHeaders(res);
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toMatch(/^gp_session=;/);
    expect(cookies[1]).toMatch(/^gp_csrf=;/);
    for (const cookie of cookies) {
      expect(cookie).toContain("Expires=Thu, 01 Jan 1970");
    }
  });
});
