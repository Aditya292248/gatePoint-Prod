// The hosted demo's invitations against createApp() on a real port and a real Postgres, with
// CONNECTOR_MODE=fake: issuing a link with the operator command, the welcome page's status check,
// redemption (one workspace per invitation, however many requests race), resuming in the same
// browser, refusing every other browser, expiry and retirement (which must also end the visitor's
// MCP credentials), isolation between two visitors, and the rules a freshly authorized Claude or
// ChatGPT agent inherits.
//
// Negative cases: another browser opening a used link (409, no cookies, no second workspace);
// concurrent redemptions from two browsers (exactly one wins); an expired, unknown or malformed
// invitation; the status check never claiming; an expired or retired demo refusing its portal
// session, its OAuth access and refresh tokens, a header grant token and a personal access token; a
// retire repeated on an invitation left half-retired closing the workspace after all; one visitor's session
// reading the other's approval; a link printed for a non-https WEB_APP_URL; and the secret never
// reaching the database or the logs.
import type { AddressInfo } from "net";
import http, { type Server as HttpServer } from "http";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, useTestDatabase } from "../test/db";
import {
  authorizeClient,
  newBrowserKey,
  redeem,
  redeemOk,
  secretFromLink,
  sessionFrom,
  type BrowserSession,
} from "../test/demoFlow";
import { connectToGatepoint } from "../../../examples/inbox-agent/src/gatepoint";

function listen(server: HttpServer): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

const databaseUrl = useTestDatabase();
const gatewayServer = http.createServer();
const gatewayPort = databaseUrl ? await listen(gatewayServer) : 0;
const BASE = `http://127.0.0.1:${gatewayPort}`;
const RESOURCE = `${BASE}/mcp`;

process.env.CONNECTOR_MODE = "fake";
process.env.DEMO_MODE = "true";
process.env.GOOGLE_SIGNIN_FAKE = "false";
// No Google client (empty, so a local gateway/.env cannot bring one back), as on the demo deployment.
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";
process.env.PUBLIC_BASE_URL = BASE;
process.env.WEB_APP_URL = "https://demo.example.test";
process.env.RATE_LIMIT_OAUTH_PER_MIN = "10000";
process.env.RATE_LIMIT_PORTAL_AUTH_PER_MIN = "10000";

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { loadConfig } = await import("../config");
const { run: runCli, readinessChecks } = await import("../cli/demo");
const { createInvitation, retireInvitation, DEMO_GRID } = await import("./invitations");
const { connectorRegistry } = await import("../pipeline/connectors");
const { generateAgentGrantToken } = await import("../mcp/grantTokens");

describe.skipIf(!databaseUrl)("hosted demo invitations (real database)", () => {
  let prisma: PrismaClient;
  const logLines: string[] = [];
  const secrets: string[] = [];
  const tenantIds: string[] = [];
  const invitationIds: string[] = [];
  const clientIds: string[] = [];
  const app = createApp({
    logger: createLogger({ level: "trace", destination: { write: (line: string) => logLines.push(line) } }),
  });
  gatewayServer.on("request", app);

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
  });

  afterAll(async () => {
    await new Promise((resolve) => gatewayServer.close(resolve));
    if (!prisma) return;
    const claimed = await prisma.demoInvitation.findMany({
      where: { id: { in: invitationIds } },
      select: { tenantId: true },
    });
    tenantIds.push(...claimed.flatMap((row) => (row.tenantId ? [row.tenantId] : [])));
    // The operator command's own rows (tenant "system"); the workspaces' rows go with cleanupTenants.
    await prisma.auditLog.deleteMany({ where: { tenantId: "system", eventType: { startsWith: "demo.invitation." } } });
    await cleanupTenants(prisma, tenantIds);
    await prisma.demoInvitation.deleteMany({ where: { id: { in: invitationIds } } });
    await prisma.oAuthClient.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.$disconnect();
  });

  async function invite(options: Parameters<typeof createInvitation>[0] = {}) {
    const created = await createInvitation(options);
    invitationIds.push(created.invitation.id);
    secrets.push(created.secret);
    return created;
  }

  async function invitationRow(id: string) {
    return prisma.demoInvitation.findUniqueOrThrow({ where: { id } });
  }

  async function connect(token: string) {
    secrets.push(token);
    return connectToGatepoint({ gatepointUrl: BASE, token });
  }

  async function authorize(browser: BrowserSession, clientName = "Claude") {
    const client = await authorizeClient(app, { browser, resource: RESOURCE, clientName });
    clientIds.push(client.clientId);
    secrets.push(client.accessToken, client.refreshToken);
    return client;
  }

  function mcpStatus(token: string) {
    return fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } },
      }),
    }).then((response) => response.status);
  }

  // ---- the operator command --------------------------------------------------------------------

  it("issues an invitation from the operator command and prints a usable https link with the secret in the fragment", async () => {
    const lines: string[] = [];
    await runCli(["invite", "--label", "Dana at Acme", "--redeem-days", "2", "--demo-hours", "6"], (line) =>
      lines.push(line),
    );
    const link = lines.map((line) => line.trim()).find((line) => line.startsWith("https://"))!;
    expect(link).toMatch(/^https:\/\/demo\.example\.test\/demo#invite=gpi_[A-Za-z0-9_-]{43}$/);
    const secret = secretFromLink(link);
    secrets.push(secret);

    const id = /^Invitation (\S+)/.exec(lines[0])![1];
    invitationIds.push(id);
    const row = await invitationRow(id);
    expect(row.label).toBe("Dana at Acme");
    expect(row.demoTtlSeconds).toBe(6 * 3600);
    expect(row.redeemBy.getTime() - row.createdAt.getTime()).toBeCloseTo(2 * 86_400_000, -4);
    // Only the hash is stored.
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(JSON.stringify(row)).not.toContain(secret.slice(4));

    const listed: string[] = [];
    await runCli(["list"], (line) => listed.push(line));
    expect(listed.find((line) => line.startsWith(id))).toMatch(/ready.*Dana at Acme/);
    expect(listed.join("\n")).not.toContain(secret);
  });

  it("refuses to print a link for a WEB_APP_URL a visitor could not open over https, and for a gateway not in demo mode", async () => {
    const before = await prisma.demoInvitation.count();
    await expect(
      runCli(["invite"], () => undefined, loadConfig({ ...process.env, WEB_APP_URL: "http://demo.example.test" })),
    ).rejects.toThrow(/not https/);
    await expect(
      runCli(["invite"], () => undefined, loadConfig({ ...process.env, DEMO_MODE: "false" })),
    ).rejects.toThrow(/DEMO_MODE=true/);
    expect(await prisma.demoInvitation.count()).toBe(before);
  });

  it("closes public sign-up: the invitation is the only way in", async () => {
    const response = await request(app).post("/v1/portal/signup").send({
      tenant_name: "Walk-in visitor",
      email: "walk-in@example.com",
      password: "a-long-enough-password",
    });
    expect(response.status).toBe(403);
    expect(response.body.error).toMatchObject({ code: "signup_not_allowed" });
    expect(response.body.error.message).toMatch(/invitation-only demo/);
    expect(await prisma.portalUser.findUnique({ where: { email: "walk-in@example.com" } })).toBeNull();
  });

  it("reports the deployment ready with one origin and its public metadata, and names what to fix otherwise", async () => {
    const lines: string[] = [];
    await runCli(["check"], (line) => lines.push(line), loadConfig({ ...process.env, WEB_APP_URL: BASE }));
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
    expect(lines.join("\n")).toContain(`ok    OAuth metadata names ${RESOURCE}`);
    expect(lines.at(-1)).toMatch(/Ready for visitors/);

    // The web UI on another origin than /mcp: the consent screen and cookies would not line up.
    const split = await readinessChecks(loadConfig({ ...process.env, WEB_APP_URL: "https://ui.example.test" }), {
      offline: true,
    });
    expect(split.filter((check) => !check.ok).map((check) => check.label)).toEqual([
      "one origin for the web UI, /mcp and OAuth (WEB_APP_URL = PUBLIC_BASE_URL)",
    ]);
    await expect(
      runCli(
        ["check", "--offline"],
        () => undefined,
        loadConfig({ ...process.env, WEB_APP_URL: "https://ui.example.test" }),
      ),
    ).rejects.toThrow(/1 check failed/);
  });

  // ---- the welcome page's status check -----------------------------------------------------------

  it("answers the status check without claiming the invitation (a link preview or prefetch cannot use it)", async () => {
    const { invitation, secret } = await invite();
    for (let i = 0; i < 3; i++) {
      const response = await request(app).post("/v1/demo/invitations/status").send({ invitation: secret });
      expect(response.status).toBe(200);
      expect(response.body.state).toBe("ready");
      expect(response.headers["set-cookie"]).toBeUndefined();
    }
    // Neither a GET of the page nor the status check touched it.
    expect((await invitationRow(invitation.id)).claimedAt).toBeNull();
  });

  it("refuses unknown and malformed invitations with a recovery message", async () => {
    for (const invitation of ["gpi_" + "A".repeat(43), "not-a-secret"]) {
      const status = await request(app).post("/v1/demo/invitations/status").send({ invitation });
      expect(status.status).toBe(404);
      expect(status.body.error.code).toBe("invitation_not_found");
      const redeemed = await redeem(app, { invitation, browser_key: newBrowserKey() });
      expect(redeemed.status).toBe(404);
      expect(redeemed.body.error.message).toMatch(/ask the presenter for a new one/i);
    }
  });

  // ---- provisioning ------------------------------------------------------------------------------

  it("provisions one private workspace on redemption and signs the browser in with session and CSRF cookies", async () => {
    const { invitation, secret } = await invite({ demoTtlMs: 3 * 3_600_000 });
    const browserKey = newBrowserKey();
    const response = await redeem(app, { invitation: secret, browser_key: browserKey, client: "chatgpt" });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ status: "created", client: "chatgpt" });
    const browser = sessionFrom(response.headers["set-cookie"])!;
    expect(browser).not.toBeNull();
    // The session cookie is HttpOnly; the CSRF cookie is readable by the page.
    const cookies = ([] as string[]).concat(response.headers["set-cookie"] ?? []);
    expect(cookies.find((cookie) => cookie.startsWith("gp_session="))).toMatch(/HttpOnly/i);
    expect(cookies.find((cookie) => cookie.startsWith("gp_csrf="))).not.toMatch(/HttpOnly/i);

    const row = await invitationRow(invitation.id);
    const tenantId = row.tenantId!;
    expect(tenantId).toBe(response.body.tenant_id);
    expect(row.client).toBe("chatgpt");
    expect(row.expiresAt!.getTime() - row.claimedAt!.getTime()).toBe(3 * 3_600_000);
    expect(row.claimantKeyHash).not.toContain(browserKey);

    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect(tenant.accessEndsAt?.getTime()).toBe(row.expiresAt!.getTime());
    expect(tenant.verifiedDomains).toEqual(["acme.com"]);
    const memberships = await prisma.tenantMembership.findMany({ where: { tenantId } });
    expect(memberships).toEqual([expect.objectContaining({ userId: row.userId, role: "ADMIN" })]);
    const user = await prisma.portalUser.findUniqueOrThrow({ where: { id: row.userId! } });
    expect(user.passwordHash).toBeNull();
    expect(user.googleSub).toBeNull();
    const connections = await prisma.connection.findMany({ where: { tenantId } });
    expect(connections).toEqual([
      expect.objectContaining({
        userId: row.userId,
        connectorId: "google",
        status: "ACTIVE",
        externalEmail: "priya@acme.com",
      }),
    ]);
    // The demo's rules are the workspace's "*" row.
    const cells = await prisma.ruleGridCell.findMany({ where: { tenantId, agentKey: "*" } });
    const effects = Object.fromEntries(cells.map((cell) => [cell.actionId, cell.effect]));
    expect(Object.fromEntries(Object.keys(DEMO_GRID).map((actionId) => [actionId, effects[actionId]]))).toEqual(
      DEMO_GRID,
    );
    // Actions the demo does not set keep their risk-tier defaults.
    expect(cells).toHaveLength(connectorRegistry.actions.length);

    // The session is an ordinary portal session: the dashboard and the demo endpoint accept it.
    const onboarding = await request(app).get("/v1/dashboard/onboarding").set("Cookie", browser.cookie);
    expect(onboarding.status).toBe(200);
    expect(onboarding.body.connectors.find((c: { connector_id: string }) => c.connector_id === "gmail")).toMatchObject({
      connected: true,
      email: "priya@acme.com",
    });
    expect(onboarding.body.mcp_url).toBe(RESOURCE);
    const current = await request(app).get("/v1/demo/current").set("Cookie", browser.cookie);
    expect(current.status).toBe(200);
    expect(current.body).toMatchObject({ client: "chatgpt", mcp_url: RESOURCE });
    // Its session ends no later than the demo.
    const session = await prisma.portalSession.findFirstOrThrow({ where: { tenantId } });
    expect(session.expiresAt.getTime()).toBeLessThanOrEqual(row.expiresAt!.getTime());
  });

  // ---- double redemption ---------------------------------------------------------------------------

  it("creates at most one workspace when the same browser double-clicks (every request gets the same demo)", async () => {
    const { invitation, secret } = await invite();
    const browserKey = newBrowserKey();
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => redeem(app, { invitation: secret, browser_key: browserKey })),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([200, 200, 200, 200, 200, 201]);
    const tenantIdsSeen = new Set(responses.map((response) => response.body.tenant_id));
    expect(tenantIdsSeen.size).toBe(1);
    const tenantId = [...tenantIdsSeen][0];
    expect((await invitationRow(invitation.id)).tenantId).toBe(tenantId);
    expect(await prisma.tenantMembership.count({ where: { tenantId } })).toBe(1);
    expect(await prisma.connection.count({ where: { tenantId } })).toBe(1);
  });

  it("lets exactly one of two browsers racing for the same link in; the other gets no session", async () => {
    const { invitation, secret } = await invite();
    const keys = [newBrowserKey(), newBrowserKey()];
    const responses = await Promise.all(
      [0, 1, 0, 1].map((index) => redeem(app, { invitation: secret, browser_key: keys[index] })),
    );
    const winners = responses.filter((response) => response.status === 201 || response.status === 200);
    const losers = responses.filter((response) => response.status === 409);
    expect(winners.length + losers.length).toBe(4);
    expect(new Set(winners.map((response) => response.body.tenant_id)).size).toBe(1);
    expect(losers.length).toBe(2);
    for (const loser of losers) {
      expect(loser.body.error.code).toBe("invitation_used");
      expect(loser.headers["set-cookie"]).toBeUndefined();
    }
    const tenantsCreated = await prisma.tenant.count({ where: { id: (await invitationRow(invitation.id)).tenantId! } });
    expect(tenantsCreated).toBe(1);
  });

  // ---- refresh and another browser ---------------------------------------------------------------

  it("resumes in the original browser (refresh, or a lost response) and refuses the same link in another browser", async () => {
    const { invitation, secret } = await invite();
    const browserKey = newBrowserKey();
    const first = await redeemOk(app, { invitation: secret, browser_key: browserKey, client: "claude" });

    // A refresh in the signed-in browser: the session cookie still works.
    expect((await request(app).get("/v1/demo/current").set("Cookie", first.browser.cookie)).status).toBe(200);
    // Reopening the link in the same browser (e.g. after the session cookie expired): resumed.
    const status = await request(app)
      .post("/v1/demo/invitations/status")
      .send({ invitation: secret, browser_key: browserKey });
    expect(status.body).toMatchObject({ state: "claimed_here", client: "claude" });
    const again = await redeemOk(app, { invitation: secret, browser_key: browserKey, client: "chatgpt" });
    expect(again.body).toMatchObject({ status: "resumed", client: "claude", tenant_id: first.body.tenant_id });
    expect((await request(app).get("/v1/demo/current").set("Cookie", again.browser.cookie)).status).toBe(200);

    // Another browser with the same link.
    const otherKey = newBrowserKey();
    const otherStatus = await request(app)
      .post("/v1/demo/invitations/status")
      .send({ invitation: secret, browser_key: otherKey });
    expect(otherStatus.body).toMatchObject({ state: "claimed_elsewhere", client: null });
    const refused = await redeem(app, { invitation: secret, browser_key: otherKey });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("invitation_used");
    expect(refused.body.error.message).toMatch(/browser where you first started/);
    expect(refused.headers["set-cookie"]).toBeUndefined();
    expect(await prisma.portalSession.count({ where: { tenantId: first.body.tenant_id } })).toBe(2);
    expect((await invitationRow(invitation.id)).tenantId).toBe(first.body.tenant_id);
  });

  // ---- expiry --------------------------------------------------------------------------------------

  it("refuses an invitation whose redemption window passed, and creates nothing", async () => {
    const { invitation, secret } = await invite();
    await prisma.demoInvitation.update({
      where: { id: invitation.id },
      data: { redeemBy: new Date(Date.now() - 1000) },
    });
    const status = await request(app).post("/v1/demo/invitations/status").send({ invitation: secret });
    expect(status.body.state).toBe("expired");
    const refused = await redeem(app, { invitation: secret, browser_key: newBrowserKey() });
    expect(refused.status).toBe(410);
    expect(refused.body.error.code).toBe("invitation_expired");
    expect(refused.body.error.message).toMatch(/new invitation/);
    expect((await invitationRow(invitation.id)).claimedAt).toBeNull();
  });

  // A full visitor flow (redeem, OAuth, MCP, tokens): about 1s alone, but over 5s with every CI file in parallel.
  it("ends a claimed demo at its own expiry, separate from the redemption deadline, including its MCP credentials", async () => {
    // A long redemption window and a demo that has already run out.
    const { invitation, secret } = await invite({ redeemWithinMs: 30 * 86_400_000 });
    const browserKey = newBrowserKey();
    const { browser, body } = await redeemOk(app, { invitation: secret, browser_key: browserKey });
    const tenantId = body.tenant_id;
    const oauthClient = await authorize(browser);
    expect(await mcpStatus(oauthClient.accessToken)).toBe(200);
    const grantToken = generateAgentGrantToken();
    secrets.push(grantToken.token);
    const userId = (await invitationRow(invitation.id)).userId!;
    await prisma.agentUserGrant.create({
      data: {
        tenantId,
        userId,
        membershipId: (
          await prisma.tenantMembership.findUniqueOrThrow({ where: { tenantId_userId: { tenantId, userId } } })
        ).id,
        agentId: oauthClient.agentId,
        tokenPrefix: grantToken.tokenPrefix,
        tokenHash: grantToken.tokenHash,
      },
    });
    expect(await mcpStatus(grantToken.token)).toBe(200);
    // A personal access token the visitor made for themselves.
    const pat = await request(app)
      .post("/v1/dashboard/personal-access-tokens")
      .set("Cookie", browser.cookie)
      .set("X-CSRF-Token", browser.csrf)
      .send({ label: "visitor CLI" });
    expect(pat.status).toBe(201);
    const patToken = pat.body.personal_access_token as string;
    secrets.push(patToken);
    const withPat = () => request(app).get("/v1/dashboard/rules").set("X-Root-Admin-Token", patToken);
    expect((await withPat()).status).toBe(200);

    const past = new Date(Date.now() - 1000);
    await prisma.tenant.update({ where: { id: tenantId }, data: { accessEndsAt: past } });
    await prisma.demoInvitation.update({ where: { id: invitation.id }, data: { expiresAt: past } });

    expect((await request(app).get("/v1/demo/current").set("Cookie", browser.cookie)).status).toBe(401);
    expect(await mcpStatus(oauthClient.accessToken)).toBe(401);
    expect(await mcpStatus(grantToken.token)).toBe(401);
    expect((await withPat()).status).toBe(401);
    const refreshed = await request(app).post("/token").type("form").send({
      grant_type: "refresh_token",
      client_id: oauthClient.clientId,
      refresh_token: oauthClient.refreshToken,
      resource: RESOURCE,
    });
    expect(refreshed.status).toBe(400);
    expect(refreshed.body.access_token).toBeUndefined();

    // Even the browser that claimed it cannot resume an ended demo.
    const resumed = await redeem(app, { invitation: secret, browser_key: browserKey });
    expect(resumed.status).toBe(410);
    expect(resumed.body.error.code).toBe("demo_ended");
  }, 20_000);

  // ---- retirement ----------------------------------------------------------------------------------

  it("retires a running demo: its session, MCP token and mailbox stop working at once", async () => {
    const { invitation, secret } = await invite();
    const { browser, body } = await redeemOk(app, { invitation: secret, browser_key: newBrowserKey() });
    const oauthClient = await authorize(browser);
    expect(await mcpStatus(oauthClient.accessToken)).toBe(200);

    const lines: string[] = [];
    await runCli(["retire", invitation.id], (line) => lines.push(line));
    expect(lines[0]).toMatch(/Retired .*workspace is closed/);

    expect((await request(app).get("/v1/demo/current").set("Cookie", browser.cookie)).status).toBe(401);
    expect(await mcpStatus(oauthClient.accessToken)).toBe(401);
    const connection = await prisma.connection.findFirstOrThrow({ where: { tenantId: body.tenant_id } });
    expect(connection.status).toBe("REVOKED");
    expect(await prisma.oAuthToken.count({ where: { tenantId: body.tenant_id, revokedAt: null } })).toBe(0);

    // Idempotent.
    expect((await retireInvitation(invitation.id)).changed).toBe(false);
  });

  it("closes the workspace when retire runs again on an invitation marked retired but left open", async () => {
    // What a retire that read the row before a concurrent redemption committed used to leave behind.
    const { invitation, secret } = await invite();
    const { browser, body } = await redeemOk(app, { invitation: secret, browser_key: newBrowserKey() });
    const oauthClient = await authorize(browser);
    await prisma.demoInvitation.update({ where: { id: invitation.id }, data: { retiredAt: new Date() } });
    expect(await mcpStatus(oauthClient.accessToken)).toBe(200);

    const again = await retireInvitation(invitation.id);
    expect(again.changed).toBe(false);
    expect(again.invitation.tenantId).toBe(body.tenant_id);
    expect(await mcpStatus(oauthClient.accessToken)).toBe(401);
    expect((await request(app).get("/v1/demo/current").set("Cookie", browser.cookie)).status).toBe(401);
    expect((await prisma.connection.findFirstOrThrow({ where: { tenantId: body.tenant_id } })).status).toBe("REVOKED");
  });

  it("retires an unused invitation so the link no longer works", async () => {
    const { invitation, secret } = await invite();
    await retireInvitation(invitation.id);
    const refused = await redeem(app, { invitation: secret, browser_key: newBrowserKey() });
    expect(refused.status).toBe(410);
    expect(refused.body.error.code).toBe("demo_ended");
    expect((await invitationRow(invitation.id)).claimedAt).toBeNull();
  });

  // ---- isolation and the inherited policy ------------------------------------------------------------

  // A full visitor flow (redeem, OAuth, MCP, tokens): about 1s alone, but over 5s with every CI file in parallel.
  it("gives two visitors separate workspaces: each authorized client inherits the demo rules and sees only its own approval", async () => {
    const visitors = await Promise.all(
      (["claude", "chatgpt"] as const).map(async (client) => {
        const { secret } = await invite();
        const { browser, body } = await redeemOk(app, { invitation: secret, browser_key: newBrowserKey(), client });
        const oauthClient = await authorize(browser, client === "claude" ? "Claude" : "ChatGPT");
        return { browser, tenantId: body.tenant_id, oauthClient };
      }),
    );
    expect(visitors[0].tenantId).not.toBe(visitors[1].tenantId);

    const approvalIds: string[] = [];
    for (const visitor of visitors) {
      // The agent was created on the consent screen; it has no rules of its own.
      const agent = await prisma.agent.findUniqueOrThrow({ where: { id: visitor.oauthClient.agentId } });
      expect(agent).toMatchObject({ tenantId: visitor.tenantId, kind: "MCP_CLIENT" });
      expect(await prisma.ruleGridCell.count({ where: { tenantId: visitor.tenantId, agentKey: agent.id } })).toBe(0);

      const connection = await connect(visitor.oauthClient.accessToken);
      try {
        const tools = (await connection.client.listTools()).tools.map((tool) => tool.name);
        expect(tools).toEqual(
          expect.arrayContaining([
            "gmail_search_messages",
            "gmail_get_message",
            "gmail_forward",
            "gatepoint_await_approval",
          ]),
        );

        // Search and read: allowed by the workspace's "*" row, so they run.
        const search = await connection.call("gmail_search_messages", { query: "Contoso" });
        expect(search.outcome).toBe("executed");
        const messages = (search.structured as { messages: Array<{ id: string; subject: string }> }).messages;
        expect(messages.map((message) => message.id)).toContain("demo-invoice-contoso");
        const read = await connection.call("gmail_get_message", { messageId: "demo-invoice-contoso" });
        expect(read.outcome).toBe("executed");
        expect(read.text).toContain("1,240.00");

        // Forward: asks first.
        const forward = await connection.call("gmail_forward", {
          messageId: "demo-invoice-contoso",
          to: ["reviewer@outside.example"],
        });
        expect(forward.outcome).toBe("approval_pending");
        const approvalId = forward.structured!.approval_id as string;
        expect(approvalId).toBeTruthy();
        approvalIds.push(approvalId);
        const approval = await prisma.approval.findUniqueOrThrow({ where: { id: approvalId } });
        expect(approval).toMatchObject({ tenantId: visitor.tenantId, agentId: agent.id, status: "PENDING" });
      } finally {
        await connection.close();
      }
    }

    // Each visitor's session reads its own approval and not the other's.
    for (const [index, visitor] of visitors.entries()) {
      const own = await request(app)
        .get(`/v1/dashboard/approvals/${approvalIds[index]}`)
        .set("Cookie", visitor.browser.cookie);
      expect(own.status).toBe(200);
      const other = await request(app)
        .get(`/v1/dashboard/approvals/${approvalIds[1 - index]}`)
        .set("Cookie", visitor.browser.cookie);
      expect(other.status).toBe(404);
      const list = await request(app).get("/v1/dashboard/approvals").set("Cookie", visitor.browser.cookie);
      expect(JSON.stringify(list.body)).toContain(approvalIds[index]);
      expect(JSON.stringify(list.body)).not.toContain(approvalIds[1 - index]);
    }
  }, 20_000);

  // ---- secrets -------------------------------------------------------------------------------------

  it("never writes an invitation secret, browser key or token to the logs", () => {
    const log = logLines.join("\n");
    expect(secrets.length).toBeGreaterThan(5);
    for (const secret of secrets) {
      expect(log).not.toContain(secret);
    }
  });
});
