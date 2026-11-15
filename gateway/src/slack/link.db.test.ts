// "Sign in with Slack" user linking end to end against a real Postgres, in CONNECTOR_MODE=fake
// (FakeSlackApi signs its own ID tokens and serves its own key set; nothing leaves the process).
// No module is mocked.
//
// Negative cases: an ID token from a different Slack team than the tenant's installation is
// refused and no link is created; a replayed, forged, cookie-less, expired, other-member or
// install-flow state links nothing; an ID token with a wrong nonce, audience or issuer, a forged
// signature, an expired token or a mismatched subject is refused; a Slack account linked to
// another member cannot be taken over (409 already_linked); the root token and PATs cannot link;
// a VIEWER cannot list or remove links; another tenant cannot see or remove this tenant's links,
// and the same Slack user id in another tenant resolves only there; a cookie-session unlink
// without the CSRF token is refused. The ID token and the code are never logged.
import { randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ROOT_TOKEN, cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const WEB_APP_URL = "http://web.test";
const LINK_CALLBACK_PATH = "/v1/dashboard/slack/link/callback";

process.env.CONNECTOR_MODE = "fake";
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.PUBLIC_BASE_URL = "http://localhost:3000";
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

const logLines: string[] = [];
const { createLogger } = await import("../lib/logger");
const testLogger = createLogger({ level: "trace", destination: { write: (line: string) => logLines.push(line) } });

const { createApp } = await import("../app");
const { fakeSlackApi, FAKE_SLACK_USER, SLACK_CLAIMS } = await import("./api");
const { SLACK_LINK_STATE_TTL_MS, resolveSlackActor } = await import("./link");

// Team ids are unique across tenants, and other test files install the fake's default team, so
// this file uses its own.
const TEAM = { id: "T0LINKTEAM", name: "Link Test Workspace" };
const OTHER_TEAM = { id: "T0LINKOTHR", name: "Other Tenant Workspace" };
const MOVED_TEAM = { id: "T0LINKMOVE", name: "Moved Workspace" };

describe.skipIf(!databaseUrl)("Slack user linking (real database, fake Slack)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  let other: SeededTenant;
  let bare: SeededTenant;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const settings = (query: string) => `${WEB_APP_URL}/settings?${query}`;
  const fake = () => fakeSlackApi();

  beforeAll(async () => {
    app = createApp({ logger: testLogger });
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "slack-link");
    other = await seedTenant(prisma, "slack-link-other");
    bare = await seedTenant(prisma, "slack-link-bare");
    await prisma.slackInstallation.create({
      data: { tenantId: t.tenantId, teamId: TEAM.id, teamName: TEAM.name, installedByUserId: t.userIds.admin },
    });
    await prisma.slackInstallation.create({
      data: { tenantId: other.tenantId, teamId: OTHER_TEAM.id, installedByUserId: other.userIds.admin },
    });
    fake().team = { ...TEAM };
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId, other?.tenantId, bare?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  /** GET /link: Slack's URL (in fake mode, our own callback with a code) and the state cookie. */
  async function startLink(token: string): Promise<{ callback: URL; cookie: string; setCookie: string }> {
    const response = await request(app).get("/v1/dashboard/slack/link").set(as(token));
    expect(response.status, JSON.stringify(response.body)).toBe(302);
    const setCookie = ([] as string[])
      .concat(response.headers["set-cookie"] ?? [])
      .find((c) => c.startsWith("gp_slack_link="));
    expect(setCookie, response.headers.location).toBeDefined();
    return { callback: new URL(response.headers.location), cookie: setCookie!.split(";")[0], setCookie: setCookie! };
  }

  function callback(token: string, query: Record<string, string>, cookie?: string) {
    const call = request(app).get(LINK_CALLBACK_PATH).query(query).set(as(token));
    return cookie ? call.set("Cookie", cookie) : call;
  }

  async function link(token: string) {
    const { callback: url, cookie } = await startLink(token);
    return callback(token, Object.fromEntries(url.searchParams), cookie);
  }

  const linksOf = (tenantId = t.tenantId) =>
    prisma.slackUserLink.findMany({ where: { tenantId }, orderBy: { linkedAt: "asc" } });

  describe("before linking", () => {
    it("tells a signed-in member they can link, and the root token that it cannot", async () => {
      const viewer = await request(app).get("/v1/dashboard/slack").set(as(t.tokens.viewer));
      expect(viewer.status).toBe(200);
      expect(viewer.body).toMatchObject({ installed: true, can_manage: false, can_link: true, link: null });

      const root = await request(app)
        .get("/v1/dashboard/slack")
        .set({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId });
      expect(root.body).toMatchObject({ can_link: false, link: null });

      const notInstalled = await request(app).get("/v1/dashboard/slack").set(as(bare.tokens.viewer));
      expect(notInstalled.body).toMatchObject({ installed: false, can_link: false, link: null });
    });

    it("refuses a PAT and the root token: linking needs a signed-in member", async () => {
      const pat = await request(app).get("/v1/dashboard/slack/link").set(as(t.tokens.pat));
      const root = await request(app)
        .get("/v1/dashboard/slack/link")
        .set({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId });
      expect([pat.status, root.status]).toEqual([403, 403]);
      expect(pat.headers["set-cookie"]).toBeUndefined();
    });

    it("sends the browser back with not_installed when the workspace has no Slack install", async () => {
      const response = await request(app).get("/v1/dashboard/slack/link").set(as(bare.tokens.viewer));
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(settings("slack_link_error=not_installed"));
      expect(response.headers["set-cookie"]).toBeUndefined();
    });

    it("binds the state to the link callback in an HttpOnly, SameSite=Lax cookie", async () => {
      const { callback: url, setCookie } = await startLink(t.tokens.viewer);
      expect(url.origin + url.pathname).toBe(`http://localhost:3000${LINK_CALLBACK_PATH}`);
      expect(setCookie).toMatch(/; Path=\/v1\/dashboard\/slack\/link\/callback/);
      expect(setCookie).toMatch(/; HttpOnly/);
      expect(setCookie).toMatch(/; SameSite=Lax/);
      expect(setCookie.split(";")[0]).toBe(`gp_slack_link=${url.searchParams.get("state")}`);
    });

    it("rejects a forged state", async () => {
      const response = await callback(t.tokens.viewer, { code: "x", state: "forged" }, "gp_slack_link=forged");
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(settings("slack_link_error=invalid_state"));
      expect(await linksOf()).toEqual([]);
    });

    it("rejects a state without the cookie that started it", async () => {
      const { callback: url } = await startLink(t.tokens.viewer);
      const response = await callback(t.tokens.viewer, Object.fromEntries(url.searchParams));
      expect(response.headers.location).toBe(settings("slack_link_error=invalid_state"));
      expect(await linksOf()).toEqual([]);
    });

    it("rejects a state another member started, even with that member's cookie", async () => {
      const { callback: url, cookie } = await startLink(t.tokens.reviewer);
      const response = await callback(t.tokens.viewer, Object.fromEntries(url.searchParams), cookie);
      expect(response.headers.location).toBe(settings("slack_link_error=invalid_state"));
      expect(await linksOf()).toEqual([]);
    });

    it("rejects an install state presented to the link callback", async () => {
      const install = await request(app).get("/v1/dashboard/slack/install").set(as(t.tokens.admin));
      const state = new URL(install.headers.location).searchParams.get("state")!;
      const response = await callback(t.tokens.admin, { code: "x", state }, `gp_slack_link=${state}`);
      expect(response.headers.location).toBe(settings("slack_link_error=invalid_state"));
      expect(await linksOf()).toEqual([]);
    });

    it("rejects an expired state", async () => {
      const { callback: url, cookie } = await startLink(t.tokens.viewer);
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + SLACK_LINK_STATE_TTL_MS + 1000 });
      try {
        const response = await callback(t.tokens.viewer, Object.fromEntries(url.searchParams), cookie);
        expect(response.headers.location).toBe(settings("slack_link_error=state_expired"));
      } finally {
        vi.useRealTimers();
      }
      expect(await linksOf()).toEqual([]);
    });

    it("reports a declined sign-in as access_denied", async () => {
      const { callback: url, cookie } = await startLink(t.tokens.viewer);
      const response = await callback(
        t.tokens.viewer,
        { state: url.searchParams.get("state")!, error: "access_denied" },
        cookie,
      );
      expect(response.headers.location).toBe(settings("slack_link_error=access_denied"));
      expect(await linksOf()).toEqual([]);
    });

    it.each([
      ["a nonce from another attempt", { claims: { nonce: "not-the-nonce-this-attempt-stored" } }],
      ["another client's audience", { claims: { aud: "someone-elses-client-id" } }],
      ["another issuer", { claims: { iss: "https://slack.example.test" } }],
      ["a signature from a key Slack never published", { foreignKey: true }],
      ["an expiry in the past", { claims: { exp: Math.floor(Date.now() / 1000) - 3600 } }],
      ["a subject that is not its Slack user", { claims: { sub: "U0SOMEONEELSE" } }],
      ["no team claim", { claims: { [SLACK_CLAIMS.teamId]: undefined } }],
    ])("refuses an ID token with %s and links nothing", async (_label, tamper) => {
      fake().tamperNextIdToken = tamper;
      const response = await link(t.tokens.viewer);
      expect(response.headers.location).toBe(settings("slack_link_error=invalid_id_token"));
      expect(await linksOf()).toEqual([]);
    });

    it("refuses an ID token from a different Slack team than the installation, and creates no link", async () => {
      fake().team = { id: "T0ELSEWHERE", name: "Someone Else's Workspace" };
      try {
        const response = await link(t.tokens.viewer);
        expect(response.status).toBe(302);
        expect(response.headers.location).toBe(settings("slack_link_error=wrong_workspace"));
      } finally {
        fake().team = { ...TEAM };
      }
      expect(await linksOf()).toEqual([]);
      expect(await resolveSlackActor(t.tenantId, "T0ELSEWHERE", FAKE_SLACK_USER.id)).toBeNull();
      expect(await resolveSlackActor(t.tenantId, TEAM.id, FAKE_SLACK_USER.id)).toBeNull();
    });
  });

  describe("link, resolve, unlink", () => {
    it("links the signed-in member to their verified Slack account", async () => {
      const response = await link(t.tokens.viewer);
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(settings("slack=linked"));

      const links = await linksOf();
      expect(links).toHaveLength(1);
      expect(links[0]).toMatchObject({
        tenantId: t.tenantId,
        portalUserId: t.userIds.viewer,
        slackTeamId: TEAM.id,
        slackUserId: FAKE_SLACK_USER.id,
        slackName: FAKE_SLACK_USER.name,
      });

      const status = await request(app).get("/v1/dashboard/slack").set(as(t.tokens.viewer));
      expect(status.body.link).toEqual({
        slack_user_id: FAKE_SLACK_USER.id,
        slack_team_id: TEAM.id,
        slack_name: FAKE_SLACK_USER.name,
        linked_at: links[0].linkedAt.toISOString(),
      });
      // Another member's status shows only their own link.
      const admin = await request(app).get("/v1/dashboard/slack").set(as(t.tokens.admin));
      expect(admin.body.link).toBeNull();
    });

    it("resolves the Slack user to the member and their current role", async () => {
      expect(await resolveSlackActor(t.tenantId, TEAM.id, FAKE_SLACK_USER.id)).toEqual({
        portalUserId: t.userIds.viewer,
        role: "VIEWER",
      });
      await prisma.tenantMembership.update({
        where: { tenantId_userId: { tenantId: t.tenantId, userId: t.userIds.viewer } },
        data: { role: "REVIEWER" },
      });
      try {
        expect(await resolveSlackActor(t.tenantId, TEAM.id, FAKE_SLACK_USER.id)).toMatchObject({ role: "REVIEWER" });
      } finally {
        await prisma.tenantMembership.update({
          where: { tenantId_userId: { tenantId: t.tenantId, userId: t.userIds.viewer } },
          data: { role: "VIEWER" },
        });
      }
      // A request naming another team, or an unknown user, resolves to nobody.
      expect(await resolveSlackActor(t.tenantId, OTHER_TEAM.id, FAKE_SLACK_USER.id)).toBeNull();
      expect(await resolveSlackActor(t.tenantId, TEAM.id, "U0NOBODY00")).toBeNull();
    });

    it("rejects replaying the state that completed the link", async () => {
      const { callback: url, cookie } = await startLink(t.tokens.viewer);
      const query = Object.fromEntries(url.searchParams);
      expect((await callback(t.tokens.viewer, query, cookie)).headers.location).toBe(settings("slack=linked"));
      const replay = await callback(t.tokens.viewer, query, cookie);
      expect(replay.headers.location).toBe(settings("slack_link_error=invalid_state"));
      expect(await linksOf()).toHaveLength(1);
    });

    it("does not let another member take over a linked Slack account (409 already_linked)", async () => {
      const before = logLines.length;
      const response = await link(t.tokens.admin);
      expect(response.headers.location).toBe(settings("slack_link_error=already_linked"));
      expect(logLines.slice(before).join("\n")).toMatch(/"code":"already_linked","status":409/);

      const links = await linksOf();
      expect(links.map((row) => [row.portalUserId, row.slackUserId])).toEqual([[t.userIds.viewer, FAKE_SLACK_USER.id]]);
    });

    it("links another member to their own Slack account, and replaces a member's link when they pick another", async () => {
      fake().user = { id: "U0ADMINUSR", name: "admin.user" };
      try {
        expect((await link(t.tokens.admin)).headers.location).toBe(settings("slack=linked"));
        fake().user = { id: "U0ADMINNEW", name: "admin.second" };
        expect((await link(t.tokens.admin)).headers.location).toBe(settings("slack=linked"));
      } finally {
        fake().user = { ...FAKE_SLACK_USER };
      }
      const links = await linksOf();
      expect(links.map((row) => [row.portalUserId, row.slackUserId]).sort()).toEqual(
        [
          [t.userIds.admin, "U0ADMINNEW"],
          [t.userIds.viewer, FAKE_SLACK_USER.id],
        ].sort(),
      );
      expect(await resolveSlackActor(t.tenantId, TEAM.id, "U0ADMINUSR")).toBeNull();
      expect(await resolveSlackActor(t.tenantId, TEAM.id, "U0ADMINNEW")).toEqual({
        portalUserId: t.userIds.admin,
        role: "ADMIN",
      });
    });

    it("keeps tenants apart: the same Slack user id links in another tenant and resolves only there", async () => {
      fake().team = { ...OTHER_TEAM };
      try {
        expect((await link(other.tokens.reviewer)).headers.location).toBe(settings("slack=linked"));
      } finally {
        fake().team = { ...TEAM };
      }
      expect(await resolveSlackActor(other.tenantId, OTHER_TEAM.id, FAKE_SLACK_USER.id)).toEqual({
        portalUserId: other.userIds.reviewer,
        role: "REVIEWER",
      });
      expect(await resolveSlackActor(t.tenantId, OTHER_TEAM.id, FAKE_SLACK_USER.id)).toBeNull();
      expect(await resolveSlackActor(other.tenantId, TEAM.id, FAKE_SLACK_USER.id)).toBeNull();
      expect((await resolveSlackActor(t.tenantId, TEAM.id, FAKE_SLACK_USER.id))?.portalUserId).toBe(t.userIds.viewer);
    });

    it("lists the tenant's links to an ADMIN only, without other tenants' links", async () => {
      const response = await request(app).get("/v1/dashboard/slack/links").set(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect(
        response.body.links.map((row: { slack_user_id: string; role: string }) => row.slack_user_id).sort(),
      ).toEqual(["U0ADMINNEW", FAKE_SLACK_USER.id].sort());
      expect(
        response.body.links.find((row: { portal_user_id: string }) => row.portal_user_id === t.userIds.viewer),
      ).toMatchObject({ role: "VIEWER", slack_team_id: TEAM.id, email: expect.stringContaining("viewer-") });
      expect(JSON.stringify(response.body)).not.toContain(other.tenantId);
      expect(JSON.stringify(response.body)).not.toContain(other.userIds.reviewer);

      const viewer = await request(app).get("/v1/dashboard/slack/links").set(as(t.tokens.viewer));
      expect(viewer.status).toBe(403);
    });

    it("does not let another tenant's ADMIN remove this tenant's link", async () => {
      const [viewerLink] = await prisma.slackUserLink.findMany({
        where: { tenantId: t.tenantId, portalUserId: t.userIds.viewer },
      });
      const response = await request(app)
        .delete(`/v1/dashboard/slack/links/${viewerLink.id}`)
        .set(as(other.tokens.admin));
      expect(response.status).toBe(404);
      expect(await prisma.slackUserLink.findUnique({ where: { id: viewerLink.id } })).not.toBeNull();

      const asViewer = await request(app).delete(`/v1/dashboard/slack/links/${viewerLink.id}`).set(as(t.tokens.viewer));
      expect(asViewer.status).toBe(403);
    });

    it("lets an ADMIN remove a member's link", async () => {
      const [adminLink] = await prisma.slackUserLink.findMany({
        where: { tenantId: t.tenantId, portalUserId: t.userIds.admin },
      });
      const response = await request(app).delete(`/v1/dashboard/slack/links/${adminLink.id}`).set(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ removed: true });
      expect(await resolveSlackActor(t.tenantId, TEAM.id, "U0ADMINNEW")).toBeNull();

      const again = await request(app).delete(`/v1/dashboard/slack/links/${adminLink.id}`).set(as(t.tokens.admin));
      expect(again.status).toBe(404);
    });

    it("refuses a cookie-session unlink without the CSRF token, and a PAT unlink", async () => {
      const csrf = await request(app)
        .delete("/v1/dashboard/slack/link")
        .set("Cookie", `gp_session=${t.tokens.viewer}; gp_csrf=expected`);
      expect(csrf.status).toBe(403);
      expect(csrf.body.error.code).toBe("csrf_failed");

      const pat = await request(app).delete("/v1/dashboard/slack/link").set(as(t.tokens.pat));
      expect(pat.status).toBe(403);
      expect(
        await prisma.slackUserLink.count({ where: { tenantId: t.tenantId, portalUserId: t.userIds.viewer } }),
      ).toBe(1);
    });

    it("unlinks the caller", async () => {
      const response = await request(app).delete("/v1/dashboard/slack/link").set(as(t.tokens.viewer));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ unlinked: true });
      expect(await linksOf()).toEqual([]);
      expect(await resolveSlackActor(t.tenantId, TEAM.id, FAKE_SLACK_USER.id)).toBeNull();

      const again = await request(app).delete("/v1/dashboard/slack/link").set(as(t.tokens.viewer));
      expect(again.body).toEqual({ unlinked: false });
      // The other tenant's link with the same Slack user id is untouched.
      expect(await linksOf(other.tenantId)).toHaveLength(1);
    });

    it("removes a member's link with their membership", async () => {
      expect((await link(t.tokens.reviewer)).headers.location).toBe(settings("slack=linked"));
      await prisma.tenantMembership.delete({
        where: { tenantId_userId: { tenantId: t.tenantId, userId: t.userIds.reviewer } },
      });
      expect(await linksOf()).toEqual([]);
      expect(await resolveSlackActor(t.tenantId, TEAM.id, FAKE_SLACK_USER.id)).toBeNull();
      // Back in, without a link, so cleanup finds the user.
      await prisma.tenantMembership.create({
        data: { tenantId: t.tenantId, userId: t.userIds.reviewer, role: "REVIEWER" },
      });
    });
  });

  describe("installation changes", () => {
    it("drops links made in the previous workspace when Slack is reinstalled into another one", async () => {
      expect((await link(t.tokens.viewer)).headers.location).toBe(settings("slack=linked"));
      fake().team = { ...MOVED_TEAM };
      try {
        const install = await request(app).get("/v1/dashboard/slack/install").set(as(t.tokens.admin));
        const setCookie = ([] as string[])
          .concat(install.headers["set-cookie"] ?? [])
          .find((c) => c.startsWith("gp_slack_oauth="))!;
        const url = new URL(install.headers.location);
        const done = await request(app)
          .get(url.pathname)
          .query(Object.fromEntries(url.searchParams))
          .set(as(t.tokens.admin))
          .set("Cookie", setCookie.split(";")[0]);
        expect(done.headers.location).toBe(settings("slack=installed"));

        expect(await linksOf()).toEqual([]);
        // Members of the new workspace link again.
        expect((await link(t.tokens.viewer)).headers.location).toBe(settings("slack=linked"));
        expect(await resolveSlackActor(t.tenantId, MOVED_TEAM.id, FAKE_SLACK_USER.id)).toMatchObject({
          portalUserId: t.userIds.viewer,
        });
      } finally {
        fake().team = { ...TEAM };
      }
    });

    it("drops every link on uninstall", async () => {
      const response = await request(app).delete("/v1/dashboard/slack").set(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect(await linksOf()).toEqual([]);
      expect(await resolveSlackActor(t.tenantId, MOVED_TEAM.id, FAKE_SLACK_USER.id)).toBeNull();
      expect(await linksOf(other.tenantId)).toHaveLength(1);
    });
  });

  it("never logs an ID token or an authorization code", () => {
    expect(logLines.length).toBeGreaterThan(0);
    expect(fake().issuedIdTokens.length).toBeGreaterThan(5);
    const logged = logLines.join("\n");
    for (const idToken of fake().issuedIdTokens) {
      expect(logged).not.toContain(idToken);
      // Not even its signature or payload part.
      for (const part of idToken.split(".").slice(1)) expect(logged).not.toContain(part);
    }
    expect(logged).not.toContain("fake-slack-oidc-code-");
  });
});
