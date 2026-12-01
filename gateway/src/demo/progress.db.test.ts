// GET /v1/demo/progress, which drives the guided setup page, against createApp() on a real port, a
// real Postgres and CONNECTOR_MODE=fake: the connection states (nothing yet, consent screen open,
// allowed but never used, connected), the client identity it may name, and the invoice forward's
// outcomes (waiting, denied, approved, executed) with the exact approval to review.
//
// Negative cases: an approved consent that no MCP request has used is not "connected"; a client
// that only calls itself "Claude" is not named as verified Claude; an older forward or an unrelated
// pending draft never stands in for the current forward; another visitor's forward never shows;
// "executed" appears only after the connector sent it (one message in the demo outbox), and a
// denied forward leaves the outbox empty; a second assistant's finished forward never hides one that
// still waits; the outcome names the assistant that made the forward; a forward whose record says sent
// but which the outbox no longer holds says so; a timed-out send is unknown, never "failed".
import type { AddressInfo } from "net";
import http, { type Server as HttpServer } from "http";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, useTestDatabase } from "../test/db";
import { authorizeClient, newBrowserKey, redeemOk, CSRF_HEADER, type BrowserSession } from "../test/demoFlow";
import { connectToGatepoint, type GatepointConnection } from "../../../examples/inbox-agent/src/gatepoint";

function listen(server: HttpServer): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

const databaseUrl = useTestDatabase();
const gatewayServer = http.createServer();
const gatewayPort = databaseUrl ? await listen(gatewayServer) : 0;
const BASE = `http://127.0.0.1:${gatewayPort}`;
const RESOURCE = `${BASE}/mcp`;
const CLAUDE_REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CONTOSO = "demo-invoice-contoso";

process.env.CONNECTOR_MODE = "fake";
process.env.DEMO_MODE = "true";
process.env.GOOGLE_SIGNIN_FAKE = "false";
process.env.PUBLIC_BASE_URL = BASE;
process.env.WEB_APP_URL = "https://demo.example.test";
process.env.RATE_LIMIT_OAUTH_PER_MIN = "10000";
process.env.RATE_LIMIT_PORTAL_AUTH_PER_MIN = "10000";

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { createInvitation } = await import("./invitations");
const { fakeGmailClientFor, resetFakeMailboxes } = await import("../pipeline/connectors/gmail");

describe.skipIf(!databaseUrl)("GET /v1/demo/progress (real database)", () => {
  let prisma: PrismaClient;
  const invitationIds: string[] = [];
  const clientIds: string[] = [];
  const connections: GatepointConnection[] = [];
  const app = createApp({ logger: createLogger({ level: "silent" }) });
  gatewayServer.on("request", app);

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
  });

  afterAll(async () => {
    await Promise.all(connections.splice(0).map((connection) => connection.close()));
    await new Promise((resolve) => gatewayServer.close(resolve));
    if (!prisma) return;
    const rows = await prisma.demoInvitation.findMany({ where: { id: { in: invitationIds } } });
    await cleanupTenants(
      prisma,
      rows.flatMap((row) => (row.tenantId ? [row.tenantId] : [])),
    );
    await prisma.demoInvitation.deleteMany({ where: { id: { in: invitationIds } } });
    await prisma.oAuthClient.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.$disconnect();
  });

  async function visitor() {
    const { invitation, secret } = await createInvitation();
    invitationIds.push(invitation.id);
    const { browser, body } = await redeemOk(app, {
      invitation: secret,
      browser_key: newBrowserKey(),
      client: "claude",
    });
    return { browser, tenantId: body.tenant_id as string };
  }

  async function authorize(browser: BrowserSession, options: { clientName?: string; redirectUri?: string } = {}) {
    const client = await authorizeClient(app, { browser, resource: RESOURCE, ...options });
    clientIds.push(client.clientId);
    return client;
  }

  async function connect(token: string) {
    const connection = await connectToGatepoint({ gatepointUrl: BASE, token });
    connections.push(connection);
    return connection;
  }

  async function progress(browser: BrowserSession) {
    const response = await request(app).get("/v1/demo/progress").set("Cookie", browser.cookie);
    expect(response.status).toBe(200);
    return response.body;
  }

  const decide = (browser: BrowserSession, toolCallId: string, decision: "approve" | "deny") =>
    request(app)
      .post(`/v1/dashboard/tool-calls/${toolCallId}/${decision}`)
      .set("Cookie", browser.cookie)
      .set(CSRF_HEADER, browser.csrf);

  it("reports connected only after the client has used its grant over MCP, and names verified Claude", async () => {
    const { browser } = await visitor();
    expect((await progress(browser)).connection).toEqual({ state: "not_started", client: null, agent: null });
    expect((await progress(browser)).chosen_client).toBe("claude");

    // The client sent the visitor to the consent screen, which bound the request to them.
    const registered = await request(app)
      .post("/register")
      .send({ client_name: "Claude", redirect_uris: [CLAUDE_REDIRECT], token_endpoint_auth_method: "none" });
    clientIds.push(registered.body.client_id);
    const authorized = await request(app)
      .get("/authorize")
      .query({
        response_type: "code",
        client_id: registered.body.client_id,
        redirect_uri: CLAUDE_REDIRECT,
        code_challenge: "a".repeat(43),
        code_challenge_method: "S256",
        resource: RESOURCE,
      });
    const requestId = new URL(authorized.headers.location as string).searchParams.get("request")!;
    await request(app).get(`/v1/oauth/consent/${requestId}`).set("Cookie", browser.cookie).expect(200);
    expect((await progress(browser)).connection.state).toBe("consent_pending");

    // Allowed, but the client has not called /mcp yet (e.g. the visitor closed the tab).
    const client = await authorize(browser, { clientName: "Claude", redirectUri: CLAUDE_REDIRECT });
    const allowed = (await progress(browser)).connection;
    expect(allowed.state).toBe("authorized");
    expect(allowed.client).toEqual({ kind: "claude", name: "Claude", verified: true });

    await (await connect(client.accessToken)).client.listTools();
    const connected = await progress(browser);
    expect(connected.connection.state).toBe("connected");
    expect(connected.connection.agent.id).toBe(client.agentId);
    expect(connected.mcp_url).toBe(RESOURCE);
    expect(connected.forward).toBeNull();
  });

  it("does not name a client as Claude or ChatGPT on its self-asserted name alone", async () => {
    const { browser } = await visitor();
    const client = await authorize(browser, { clientName: "Claude" });
    await (await connect(client.accessToken)).client.listTools();
    expect((await progress(browser)).connection.client).toEqual({ kind: null, name: "Claude", verified: false });
  });

  it("follows the current forward from waiting to denied, with the exact approval and the mailbox's own metadata", async () => {
    const { browser, tenantId } = await visitor();
    const other = await visitor();
    const client = await authorize(browser);
    const otherClient = await authorize(other.browser);
    const connection = await connect(client.accessToken);
    const otherConnection = await connect(otherClient.accessToken);

    // An earlier run, already denied, and an unrelated pending draft.
    const earlier = await connection.call("gmail_forward", { messageId: CONTOSO, to: ["someone@outside.example"] });
    await decide(
      browser,
      (await prisma.approval.findUniqueOrThrow({ where: { id: earlier.structured!.approval_id as string } }))
        .toolCallId!,
      "deny",
    ).expect(200);
    await connection.call("gmail_create_draft", { to: ["x@outside.example"], subject: "Hi", body: "Draft" });
    // The other visitor's pending forward.
    await otherConnection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });

    const forward = await connection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });
    expect(forward.outcome).toBe("approval_pending");
    const approvalId = forward.structured!.approval_id as string;
    const approval = await prisma.approval.findUniqueOrThrow({ where: { id: approvalId } });

    const body = await progress(browser);
    // This workspace's pending forward and draft; the other visitor's forward does not count.
    expect(body.pending_approvals).toBe(2);
    const waiting = body.forward;
    expect(waiting).toMatchObject({
      approval_id: approvalId,
      tool_call_id: approval.toolCallId,
      agent_id: client.agentId,
      status: "waiting",
      recipients: ["reviewer@outside.example"],
      external: true,
      message: {
        id: CONTOSO,
        subject: "Your Contoso Cloud invoice INV-0088",
        from: '"Contoso Cloud" <invoices@contoso.example>',
        attachments: ["INV-0088.pdf"],
      },
      decided_at: null,
    });

    await decide(browser, approval.toolCallId!, "deny").expect(200);
    const denied = (await progress(browser)).forward;
    expect(denied).toMatchObject({ approval_id: approvalId, status: "denied" });
    expect(denied.decided_at).not.toBeNull();
    // The assistant gets the outcome over MCP; nothing was sent.
    const outcome = await connection.call("gatepoint_await_approval", { approval_id: approvalId });
    expect(outcome.outcome).toBe("denied");
    const connectionId = (await prisma.connection.findFirstOrThrow({ where: { tenantId } })).id;
    expect(fakeGmailClientFor({ tenantId, connectionId }).sent).toHaveLength(0);
  });

  it("says approved after the decision and executed only once the connector sent it to the demo outbox", async () => {
    const { browser, tenantId } = await visitor();
    const client = await authorize(browser);
    const connection = await connect(client.accessToken);
    const forward = await connection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });
    const approvalId = forward.structured!.approval_id as string;
    const { toolCallId } = await prisma.approval.findUniqueOrThrow({ where: { id: approvalId } });

    await decide(browser, toolCallId!, "approve").expect(200);
    expect((await progress(browser)).forward.status).toBe("approved");
    const connectionId = (await prisma.connection.findFirstOrThrow({ where: { tenantId } })).id;
    expect(fakeGmailClientFor({ tenantId, connectionId }).sent).toHaveLength(0);

    const outcome = await connection.call("gatepoint_await_approval", { approval_id: approvalId });
    expect(outcome.outcome).toBe("executed");
    expect((await progress(browser)).forward.status).toBe("executed");
    const sent = fakeGmailClientFor({ tenantId, connectionId }).sent;
    expect(sent).toHaveLength(1);
    expect(sent[0].email.to).toContain("reviewer@outside.example");
    expect(sent[0].attachments.map((attachment) => attachment.filename)).toEqual(["INV-0088.pdf"]);
  });

  it("follows the Contoso forward across a reconnect, ahead of a newer forward of another message", async () => {
    const { browser } = await visitor();
    const first = await authorize(browser);
    const firstConnection = await connect(first.accessToken);
    const contoso = await firstConnection.call("gmail_forward", {
      messageId: CONTOSO,
      to: ["reviewer@outside.example"],
    });
    const contosoApproval = contoso.structured!.approval_id as string;

    // The visitor connects again (a second agent) and that agent forwards a different invoice.
    const second = await authorize(browser);
    const secondConnection = await connect(second.accessToken);
    await secondConnection.call("gmail_forward", {
      messageId: "demo-invoice-fabrikam",
      to: ["reviewer@outside.example"],
    });
    expect((await progress(browser)).forward).toMatchObject({
      approval_id: contosoApproval,
      agent_id: first.agentId,
      status: "waiting",
      prompt_invoice: true,
    });

    // The Contoso forward from the newer agent is the one to follow from then on.
    const again = await secondConnection.call("gmail_forward", {
      messageId: CONTOSO,
      to: ["reviewer@outside.example"],
    });
    expect((await progress(browser)).forward).toMatchObject({
      approval_id: again.structured!.approval_id as string,
      agent_id: second.agentId,
    });
  });

  it("says whether the forward shown is the demo prompt's invoice, so the page needs no copy of its id", async () => {
    const { browser } = await visitor();
    const client = await authorize(browser);
    const connection = await connect(client.accessToken);
    await connection.call("gmail_forward", { messageId: "demo-invoice-fabrikam", to: ["reviewer@outside.example"] });
    expect((await progress(browser)).forward).toMatchObject({
      prompt_invoice: false,
      message: { id: "demo-invoice-fabrikam" },
    });
  });

  it("treats a waiting forward whose approval has expired as expired before the sweeper runs, and never ranks it first", async () => {
    const { browser } = await visitor();
    const client = await authorize(browser);
    const connection = await connect(client.accessToken);
    const old = await connection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });
    const oldApproval = old.structured!.approval_id as string;
    await prisma.approval.update({ where: { id: oldApproval }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    // Alone, it reads as expired (no Review link that would answer 409), and is not counted as waiting.
    expect((await progress(browser)).forward).toMatchObject({
      approval_id: oldApproval,
      status: "expired",
      others_waiting: 0,
    });
    expect((await progress(browser)).pending_approvals).toBe(0);

    // A newer forward that was sent is shown instead of the expired one.
    const newer = await connection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });
    const newerApproval = newer.structured!.approval_id as string;
    const { toolCallId } = await prisma.approval.findUniqueOrThrow({ where: { id: newerApproval } });
    await decide(browser, toolCallId!, "approve").expect(200);
    await connection.call("gatepoint_await_approval", { approval_id: newerApproval });
    expect((await progress(browser)).forward).toMatchObject({ approval_id: newerApproval, status: "executed" });
  });

  it("says when another forward already reached the outbox while an older one is still waiting", async () => {
    const { browser } = await visitor();
    const client = await authorize(browser);
    const connection = await connect(client.accessToken);
    const waiting = await connection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });
    const sent = await connection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });
    const sentApproval = sent.structured!.approval_id as string;
    const { toolCallId } = await prisma.approval.findUniqueOrThrow({ where: { id: sentApproval } });
    await decide(browser, toolCallId!, "approve").expect(200);
    await connection.call("gatepoint_await_approval", { approval_id: sentApproval });

    expect((await progress(browser)).forward).toMatchObject({
      approval_id: waiting.structured!.approval_id,
      status: "waiting",
      others_sent: 1,
    });
  });

  it("keeps a forward that still waits for the visitor in view when a second assistant's newer forward has finished", async () => {
    const { browser } = await visitor();
    const first = await authorize(browser);
    const firstConnection = await connect(first.accessToken);
    const waiting = await firstConnection.call("gmail_forward", {
      messageId: CONTOSO,
      to: ["reviewer@outside.example"],
    });

    const second = await authorize(browser);
    const secondConnection = await connect(second.accessToken);
    const newer = await secondConnection.call("gmail_forward", {
      messageId: CONTOSO,
      to: ["reviewer@outside.example"],
    });
    const newerCall = await prisma.approval.findUniqueOrThrow({
      where: { id: newer.structured!.approval_id as string },
    });
    // Both wait: the newest is shown, and the page knows one more waits.
    expect((await progress(browser)).forward).toMatchObject({
      approval_id: newer.structured!.approval_id,
      status: "waiting",
      others_waiting: 1,
    });

    await decide(browser, newerCall.toolCallId!, "deny").expect(200);
    expect((await progress(browser)).forward).toMatchObject({
      approval_id: waiting.structured!.approval_id,
      agent_id: first.agentId,
      status: "waiting",
      others_waiting: 0,
    });
  });

  it("names the assistant that made the forward, not the one that connected last", async () => {
    const { browser } = await visitor();
    const claude = await authorize(browser, { clientName: "Claude", redirectUri: CLAUDE_REDIRECT });
    const claudeConnection = await connect(claude.accessToken);
    await claudeConnection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });

    const other = await authorize(browser, { clientName: "Some app" });
    await (await connect(other.accessToken)).client.listTools();

    const body = await progress(browser);
    expect(body.connection.client).toEqual({ kind: null, name: "Some app", verified: false });
    expect(body.forward.agent_id).toBe(claude.agentId);
    expect(body.forward.client).toEqual({ kind: "claude", name: "Claude", verified: true });
  });

  it("checks the demo outbox before calling a forward sent, and reports a timed-out send as unknown", async () => {
    const { browser } = await visitor();
    const client = await authorize(browser);
    const connection = await connect(client.accessToken);
    const forward = await connection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });
    const approvalId = forward.structured!.approval_id as string;
    const { toolCallId } = await prisma.approval.findUniqueOrThrow({ where: { id: approvalId } });
    expect((await progress(browser)).forward.in_outbox).toBeNull();

    await decide(browser, toolCallId!, "approve").expect(200);
    await connection.call("gatepoint_await_approval", { approval_id: approvalId });
    expect((await progress(browser)).forward).toMatchObject({ status: "executed", in_outbox: true });

    // The gateway restarted: the simulated mailbox starts over, but the record still says it ran.
    resetFakeMailboxes();
    expect((await progress(browser)).forward).toMatchObject({ status: "executed", in_outbox: false });

    // A send that timed out may or may not have gone out: never "the mailbox refused it".
    await prisma.toolCall.update({
      where: { id: toolCallId! },
      data: { status: "FAILED", errorCode: "upstream_timeout", response: undefined },
    });
    expect((await progress(browser)).forward).toMatchObject({ status: "outcome_unknown", in_outbox: null });
  });

  it("reports a forward a rule refused as blocked, not as the visitor's denial", async () => {
    const { browser } = await visitor();
    const client = await authorize(browser);
    const connection = await connect(client.accessToken);
    const blocked = await request(app)
      .put(`/v1/dashboard/rules/${encodeURIComponent("*")}/gmail.forward`)
      .set("Cookie", browser.cookie)
      .set(CSRF_HEADER, browser.csrf)
      .send({ effect: "BLOCK", conditions: [] });
    expect(blocked.status).toBe(200);

    const forward = await connection.call("gmail_forward", { messageId: CONTOSO, to: ["reviewer@outside.example"] });
    expect(forward.outcome).toBe("blocked");
    expect((await progress(browser)).forward).toMatchObject({
      status: "blocked",
      blocked_reason: "rule",
      approval_id: null,
    });
  });

  it("tells anyone, signed in or not, that this gateway runs the demo", async () => {
    const response = await request(app).get("/v1/demo/mode");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ demo: true });
  });

  it("answers 404 for a workspace that is not a demo", async () => {
    // A demo visitor's session whose workspace is detached from its invitation stands in for an
    // ordinary workspace's session.
    const { browser, tenantId } = await visitor();
    const row = await prisma.demoInvitation.findFirstOrThrow({ where: { tenantId } });
    await prisma.demoInvitation.update({ where: { id: row.id }, data: { tenantId: null } });
    try {
      const response = await request(app).get("/v1/demo/progress").set("Cookie", browser.cookie);
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("not_a_demo");
    } finally {
      await prisma.demoInvitation.update({ where: { id: row.id }, data: { tenantId } });
    }
  });
});
