// Slack install end to end against a real Postgres, in CONNECTOR_MODE=fake (FakeSlackApi: no
// Slack workspace, nothing leaves the process). No module is mocked.
//
// Negative cases: a VIEWER (and a REVIEWER, a PAT and the root token) cannot install; a replayed,
// forged, expired, other-tenant or cookie-less state stores nothing; a VIEWER cannot pick the
// channel or uninstall; an archived, unknown or private channel is refused; another tenant cannot
// install a workspace this one has (and this one's token is not revoked); a token Slack issued is
// revoked when storing it fails; DELETE with a cookie session but no CSRF token is refused. The bot
// token is stored encrypted and never logged or returned.
import { createHash, randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { EXPIRED_STATE_GRACE_MS } from "../lib/stateSweep";
import { ROOT_TOKEN, cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const WEB_APP_URL = "http://web.test";
const CALLBACK_PATH = "/v1/dashboard/slack/callback";

process.env.CONNECTOR_MODE = "fake";
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.PUBLIC_BASE_URL = "http://localhost:3000";
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

// Every log line the app and the install code write, at the most verbose level.
const logLines: string[] = [];
const { createLogger } = await import("../lib/logger");
const testLogger = createLogger({ level: "trace", destination: { write: (line: string) => logLines.push(line) } });

const { createApp } = await import("../app");
const { fakeSlackApi, FAKE_PRIVATE_CHANNEL_ID, FAKE_SLACK_TEAM } = await import("./api");
const { getCredential } = await import("../vault");
const { SLACK_STATE_TTL_MS } = await import("./install");

describe.skipIf(!databaseUrl)("Slack install (real database, fake Slack)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  let other: SeededTenant;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const settings = (query: string) => `${WEB_APP_URL}/settings?${query}`;

  beforeAll(async () => {
    app = createApp({ logger: testLogger });
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "slack");
    other = await seedTenant(prisma, "slack-other");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId, other?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  /** GET /install: Slack's URL (in fake mode, our own callback with a code) and the state cookie. */
  async function startInstall(token: string): Promise<{ callback: URL; cookie: string; setCookie: string }> {
    const response = await request(app).get("/v1/dashboard/slack/install").set(as(token));
    expect(response.status, JSON.stringify(response.body)).toBe(302);
    const setCookie = ([] as string[])
      .concat(response.headers["set-cookie"] ?? [])
      .find((c) => c.startsWith("gp_slack_oauth="));
    expect(setCookie).toBeDefined();
    return { callback: new URL(response.headers.location), cookie: setCookie!.split(";")[0], setCookie: setCookie! };
  }

  function callback(token: string, query: Record<string, string>, cookie?: string) {
    const call = request(app).get(CALLBACK_PATH).query(query).set(as(token));
    return cookie ? call.set("Cookie", cookie) : call;
  }

  async function install(token: string) {
    const { callback: url, cookie } = await startInstall(token);
    return callback(token, Object.fromEntries(url.searchParams), cookie);
  }

  async function slackRows(tenantId = t.tenantId) {
    const [installations, credentials] = await Promise.all([
      prisma.slackInstallation.findMany({ where: { tenantId } }),
      prisma.vaultedCredential.findMany({ where: { tenantId, ownerType: "slack_installation" } }),
    ]);
    return { installations, credentials };
  }

  describe("before install", () => {
    it("reports Slack as configured (fake mode) and not installed, to any member", async () => {
      const response = await request(app).get("/v1/dashboard/slack").set(as(t.tokens.viewer));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        configured: true,
        mode: "fake",
        scopes: ["channels:read", "chat:write"],
        can_manage: false,
        installed: false,
        installation: null,
      });
      const asAdmin = await request(app).get("/v1/dashboard/slack").set(as(t.tokens.admin));
      expect(asAdmin.body.can_manage).toBe(true);
    });

    it.each([
      ["VIEWER", "viewer"],
      ["REVIEWER", "reviewer"],
    ] as const)("refuses a %s starting the install and stores no state", async (_label, role) => {
      const states = await prisma.oAuthState.count({ where: { tenantId: t.tenantId, connectorId: "slack" } });
      const response = await request(app).get("/v1/dashboard/slack/install").set(as(t.tokens[role]));

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(await prisma.oAuthState.count({ where: { tenantId: t.tenantId, connectorId: "slack" } })).toBe(states);
    });

    it("refuses a VIEWER completing an ADMIN's install", async () => {
      const { callback: url, cookie } = await startInstall(t.tokens.admin);
      const response = await callback(t.tokens.viewer, Object.fromEntries(url.searchParams), cookie);
      expect(response.status).toBe(403);
      expect((await slackRows()).installations).toEqual([]);
    });

    it("refuses a PAT and the root token: the install needs a signed-in ADMIN", async () => {
      const pat = await request(app).get("/v1/dashboard/slack/install").set(as(t.tokens.pat));
      const root = await request(app)
        .get("/v1/dashboard/slack/install")
        .set({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId });
      expect([pat.status, root.status]).toEqual([403, 403]);
    });

    it("binds the state to the callback in an HttpOnly, SameSite=Lax cookie", async () => {
      const { callback: url, setCookie } = await startInstall(t.tokens.admin);
      expect(url.origin + url.pathname).toBe(`http://localhost:3000${CALLBACK_PATH}`);
      expect(setCookie).toMatch(/; Path=\/v1\/dashboard\/slack\/callback/);
      expect(setCookie).toMatch(/; HttpOnly/);
      expect(setCookie).toMatch(/; SameSite=Lax/);
      expect(setCookie.split(";")[0]).toBe(`gp_slack_oauth=${url.searchParams.get("state")}`);
    });

    it("rejects a forged state", async () => {
      const response = await callback(t.tokens.admin, { code: "x", state: "forged" }, "gp_slack_oauth=forged");
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(settings("slack_error=invalid_state"));
      expect((await slackRows()).installations).toEqual([]);
    });

    it("rejects a state without the cookie that started it, and burns the state", async () => {
      const { callback: url, cookie } = await startInstall(t.tokens.admin);
      const query = Object.fromEntries(url.searchParams);
      const issued = fakeSlackApi().issuedTokens.length;

      const noCookie = await callback(t.tokens.admin, query);
      expect(noCookie.headers.location).toBe(settings("slack_error=invalid_state"));
      // The right cookie cannot rescue a state that was already presented.
      const retry = await callback(t.tokens.admin, query, cookie);
      expect(retry.headers.location).toBe(settings("slack_error=invalid_state"));

      expect(fakeSlackApi().issuedTokens).toHaveLength(issued);
      expect((await slackRows()).installations).toEqual([]);
    });

    it("rejects a state whose cookie belongs to another install attempt", async () => {
      const first = await startInstall(t.tokens.admin);
      const second = await startInstall(t.tokens.admin);
      const response = await callback(t.tokens.admin, Object.fromEntries(first.callback.searchParams), second.cookie);
      expect(response.headers.location).toBe(settings("slack_error=invalid_state"));
      expect((await slackRows()).installations).toEqual([]);
    });

    it("rejects a state issued in another tenant", async () => {
      const { callback: url, cookie } = await startInstall(other.tokens.admin);
      const response = await callback(t.tokens.admin, Object.fromEntries(url.searchParams), cookie);
      expect(response.headers.location).toBe(settings("slack_error=invalid_state"));
      expect((await slackRows()).installations).toEqual([]);
      expect((await slackRows(other.tenantId)).installations).toEqual([]);
    });

    it("rejects an expired state", async () => {
      const { callback: url, cookie } = await startInstall(t.tokens.admin);
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + SLACK_STATE_TTL_MS + 1000 });
      try {
        const response = await callback(t.tokens.admin, Object.fromEntries(url.searchParams), cookie);
        expect(response.headers.location).toBe(settings("slack_error=state_expired"));
      } finally {
        vi.useRealTimers();
      }
      expect((await slackRows()).installations).toEqual([]);
    });

    it("a just-expired state survives another tenant's start and still answers state_expired", async () => {
      const { callback: url, cookie } = await startInstall(t.tokens.admin);
      const stateHash = createHash("sha256").update(url.searchParams.get("state")!).digest("hex");
      await prisma.oAuthState.update({ where: { stateHash }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const abandoned = await prisma.oAuthState.create({
        data: {
          stateHash: randomBytes(32).toString("hex"),
          tenantId: t.tenantId,
          userId: t.userIds.admin,
          connectorId: "slack",
          codeVerifier: "",
          expiresAt: new Date(Date.now() - EXPIRED_STATE_GRACE_MS - 1000),
        },
      });

      // The worst interleaving of a concurrent install start: its sweep runs before this callback.
      await startInstall(other.tokens.admin);
      const response = await callback(t.tokens.admin, Object.fromEntries(url.searchParams), cookie);

      expect(response.headers.location).toBe(settings("slack_error=state_expired"));
      expect((await slackRows()).installations).toEqual([]);
      // The sweep still deletes rows expired for longer than the grace.
      expect(await prisma.oAuthState.count({ where: { stateHash: abandoned.stateHash } })).toBe(0);
    });

    it("reports a declined install as access_denied", async () => {
      const { callback: url, cookie } = await startInstall(t.tokens.admin);
      const response = await callback(
        t.tokens.admin,
        { state: url.searchParams.get("state")!, error: "access_denied" },
        cookie,
      );
      expect(response.headers.location).toBe(settings("slack_error=access_denied"));
      expect((await slackRows()).installations).toEqual([]);
    });

    it("answers 404 slack_not_installed for channels, channel and uninstall", async () => {
      const responses = await Promise.all([
        request(app).get("/v1/dashboard/slack/channels").set(as(t.tokens.admin)),
        request(app).put("/v1/dashboard/slack/channel").set(as(t.tokens.admin)).send({ channel_id: "C0FAKEAPPR" }),
        request(app).delete("/v1/dashboard/slack").set(as(t.tokens.admin)),
      ]);
      expect(responses.map((response) => [response.status, response.body.error?.code])).toEqual([
        [404, "slack_not_installed"],
        [404, "slack_not_installed"],
        [404, "slack_not_installed"],
      ]);
    });
  });

  describe("install, channel, reinstall, uninstall", () => {
    let installationId: string;
    let firstToken: string;

    it("installs: records the workspace and vaults the bot token for this row", async () => {
      const response = await install(t.tokens.admin);
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(settings("slack=installed"));
      // The state cookie is cleared on the way out.
      expect(String(response.headers["set-cookie"])).toMatch(/gp_slack_oauth=;.*Expires=Thu, 01 Jan 1970/);

      const { installations, credentials } = await slackRows();
      expect(installations).toHaveLength(1);
      const [installation] = installations;
      expect(installation).toMatchObject({
        teamId: FAKE_SLACK_TEAM.id,
        teamName: FAKE_SLACK_TEAM.name,
        channelId: null,
        installedByUserId: t.userIds.admin,
      });
      installationId = installation.id;
      firstToken = fakeSlackApi().issuedTokens.at(-1)!;

      expect(credentials.map((c) => c.ownerId)).toEqual([installation.id]);
      const secret = await getCredential({
        tenantId: t.tenantId,
        ownerType: "slack_installation",
        ownerId: installation.id,
      });
      expect(secret).toMatchObject({ botToken: firstToken, scope: "channels:read,chat:write" });
    });

    it("stores the token encrypted and never logs or returns it", async () => {
      const [credential] = (await slackRows()).credentials;
      for (const column of [credential.ciphertext, credential.iv, credential.authTag, credential.wrappedDek]) {
        expect(Buffer.from(column).includes(Buffer.from(firstToken))).toBe(false);
      }
      expect(Buffer.from(credential.ciphertext).includes(Buffer.from("xoxb-"))).toBe(false);

      const status = await request(app).get("/v1/dashboard/slack").set(as(t.tokens.viewer));
      expect(status.body).toMatchObject({
        installed: true,
        installation: { team_id: FAKE_SLACK_TEAM.id, installed_by_user_id: t.userIds.admin, channel_id: null },
      });
      expect(JSON.stringify(status.body)).not.toContain(firstToken);

      await vi.waitFor(async () => {
        const entries = await prisma.auditLog.findMany({
          where: { tenantId: t.tenantId, eventType: "slack.installed" },
        });
        expect(entries.some((entry) => entry.success)).toBe(true);
        expect(JSON.stringify(entries)).not.toContain(firstToken);
      });

      expect(logLines.length).toBeGreaterThan(0);
      expect(logLines.join("\n")).not.toContain(firstToken);
      expect(logLines.join("\n")).not.toContain("xoxb-");
    });

    it("rejects replaying the state that completed the install", async () => {
      const { callback: url, cookie } = await startInstall(t.tokens.admin);
      const query = Object.fromEntries(url.searchParams);
      expect((await callback(t.tokens.admin, query, cookie)).headers.location).toBe(settings("slack=installed"));
      const tokensAfterFirst = fakeSlackApi().issuedTokens.length;

      const replay = await callback(t.tokens.admin, query, cookie);
      expect(replay.headers.location).toBe(settings("slack_error=invalid_state"));
      expect(fakeSlackApi().issuedTokens).toHaveLength(tokensAfterFirst);
      firstToken = fakeSlackApi().issuedTokens.at(-1)!;
    });

    it("lists the public channels the bot can see, without archived ones", async () => {
      const response = await request(app).get("/v1/dashboard/slack/channels").set(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect(response.body.channels.map((c: { id: string }) => c.id)).toEqual(["C0FAKEAPPR", "C0FAKEGENL"]);
      expect(JSON.stringify(response.body)).not.toContain(firstToken);
    });

    it("refuses a VIEWER picking the channel or uninstalling", async () => {
      const put = await request(app)
        .put("/v1/dashboard/slack/channel")
        .set(as(t.tokens.viewer))
        .send({ channel_id: "C0FAKEAPPR" });
      const del = await request(app).delete("/v1/dashboard/slack").set(as(t.tokens.viewer));
      expect([put.status, del.status]).toEqual([403, 403]);
      expect((await slackRows()).installations[0].channelId).toBeNull();
    });

    it("refuses an unknown, archived, private or malformed channel", async () => {
      const put = (channelId: string) =>
        request(app).put("/v1/dashboard/slack/channel").set(as(t.tokens.admin)).send({ channel_id: channelId });
      const [unknown, archived, privateChannel, legacyPrivate, malformed] = await Promise.all([
        put("C0NOTREAL1"),
        put("C0FAKEOLDX"),
        put(FAKE_PRIVATE_CHANNEL_ID),
        put("G0LEGACYPRIV"),
        put("general"),
      ]);
      expect([unknown.status, unknown.body.error.code]).toEqual([400, "invalid_channel"]);
      expect([archived.status, archived.body.error.code]).toEqual([400, "invalid_channel"]);
      // Slack answers missing_scope here; a reinstall would not help, so it is not reinstall_required.
      expect([privateChannel.status, privateChannel.body.error.code]).toEqual([400, "invalid_channel"]);
      expect([legacyPrivate.status, legacyPrivate.body.error.code]).toEqual([400, "invalid_request"]);
      expect([malformed.status, malformed.body.error.code]).toEqual([400, "invalid_request"]);
      expect((await slackRows()).installations[0].channelId).toBeNull();
    });

    it("sets the approval channel", async () => {
      const response = await request(app)
        .put("/v1/dashboard/slack/channel")
        .set(as(t.tokens.admin))
        .send({ channel_id: "C0FAKEAPPR" });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        installation: { channel_id: "C0FAKEAPPR" },
        channel: { id: "C0FAKEAPPR", name: "gatepoint-approvals", is_member: true },
      });
      expect((await slackRows()).installations[0].channelId).toBe("C0FAKEAPPR");
    });

    it("does not let another tenant's ADMIN touch this installation", async () => {
      const put = await request(app)
        .put("/v1/dashboard/slack/channel")
        .set(as(other.tokens.admin))
        .send({ channel_id: "C0FAKEGENL" });
      const del = await request(app).delete("/v1/dashboard/slack").set(as(other.tokens.admin));
      expect([put.status, del.status]).toEqual([404, 404]);
      expect((await slackRows()).installations).toMatchObject([{ id: installationId, channelId: "C0FAKEAPPR" }]);
    });

    it("refuses another tenant installing the same workspace, and leaves this tenant's token alone", async () => {
      const response = await install(other.tokens.admin);
      expect(response.headers.location).toBe(settings("slack_error=workspace_in_use"));
      expect(await slackRows(other.tenantId)).toEqual({ installations: [], credentials: [] });

      // Slack would have handed the other tenant this tenant's own token: it must stay valid.
      expect(fakeSlackApi().revokedTokens.has(firstToken)).toBe(false);
      const channels = await request(app).get("/v1/dashboard/slack/channels").set(as(t.tokens.admin));
      expect(channels.status).toBe(200);
      expect((await slackRows()).installations).toMatchObject([{ id: installationId, teamId: FAKE_SLACK_TEAM.id }]);
    });

    it("reinstalls in place: same row and channel, new token, old token revoked", async () => {
      const response = await install(t.tokens.admin);
      expect(response.headers.location).toBe(settings("slack=installed"));
      const newToken = fakeSlackApi().issuedTokens.at(-1)!;
      expect(newToken).not.toBe(firstToken);

      const { installations, credentials } = await slackRows();
      expect(installations).toMatchObject([{ id: installationId, channelId: "C0FAKEAPPR" }]);
      expect(credentials).toHaveLength(1);
      const secret = await getCredential({
        tenantId: t.tenantId,
        ownerType: "slack_installation",
        ownerId: installationId,
      });
      expect(secret?.botToken).toBe(newToken);
      expect(fakeSlackApi().revokedTokens.has(firstToken)).toBe(true);
      firstToken = newToken;
    });

    it("still reinstalls when the previous token cannot be decrypted, and logs that it was not revoked", async () => {
      await prisma.vaultedCredential.updateMany({
        where: { tenantId: t.tenantId, ownerType: "slack_installation" },
        data: { ciphertext: randomBytes(48) },
      });
      const before = logLines.length;

      const response = await install(t.tokens.admin);
      expect(response.headers.location).toBe(settings("slack=installed"));
      const newToken = fakeSlackApi().issuedTokens.at(-1)!;
      const secret = await getCredential({
        tenantId: t.tenantId,
        ownerType: "slack_installation",
        ownerId: installationId,
      });
      expect(secret?.botToken).toBe(newToken);
      expect(fakeSlackApi().revokedTokens.has(firstToken)).toBe(false);
      expect(logLines.slice(before).join("\n")).toContain("Could not read the previous Slack bot token");
      firstToken = newToken;
    });

    it("refuses a cookie-session uninstall without the CSRF token", async () => {
      const response = await request(app)
        .delete("/v1/dashboard/slack")
        .set("Cookie", `gp_session=${t.tokens.admin}; gp_csrf=expected`);
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("csrf_failed");
      expect((await slackRows()).installations).toHaveLength(1);
    });

    it("uninstalls: revokes the token at Slack and deletes the row and the vaulted token", async () => {
      const response = await request(app).delete("/v1/dashboard/slack").set(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ uninstalled: true, upstream_revoked: true });
      expect(fakeSlackApi().revokedTokens.has(firstToken)).toBe(true);
      expect(await slackRows()).toEqual({ installations: [], credentials: [] });

      const again = await request(app).delete("/v1/dashboard/slack").set(as(t.tokens.admin));
      expect(again.status).toBe(404);
    });

    it("revokes the token Slack issued when storing the install fails", async () => {
      // The vault refuses tenant ids with "|" (they are part of its AAD), so putCredential throws
      // after the row was created and Slack already issued the token.
      const broken = await seedTenant(prisma, "slack|vault");
      const api = fakeSlackApi();
      api.team = { id: "T0BROKENWS", name: "Broken" };
      try {
        const response = await install(broken.tokens.admin);
        expect(response.status).toBe(500);
        const issued = api.issuedTokens.at(-1)!;
        expect(api.revokedTokens.has(issued)).toBe(true);
        expect(await slackRows(broken.tenantId)).toEqual({ installations: [], credentials: [] });
      } finally {
        api.team = { ...FAKE_SLACK_TEAM };
        await cleanupTenants(prisma, [broken.tenantId]);
      }
    });

    it("deletes the vaulted token when the row is deleted directly (trigger)", async () => {
      await install(t.tokens.admin);
      expect((await slackRows()).credentials).toHaveLength(1);
      await prisma.slackInstallation.deleteMany({ where: { tenantId: t.tenantId } });
      expect(await slackRows()).toEqual({ installations: [], credentials: [] });
    });
  });
});
