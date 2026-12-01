// The hosted demo's definition of done, end to end over HTTP and MCP against createApp() on a real
// port, a real Postgres and CONNECTOR_MODE=fake, with DEMO_MODE=true: two people get separate
// invitations; each redeems theirs in their own browser, authorizes their own chat client through the
// real OAuth flow (/authorize, the consent API, PKCE token exchange: the client's own tokens, never a
// grant token). Visitor one's client identifies itself the way Claude does by default, with a Client
// ID Metadata Document that also lists a grant Gatepoint does not offer (jwt-bearer); visitor two's
// registers through Dynamic Client Registration. Each reads the $1,240 Contoso invoice with that client's token
// and asks to forward it. Each sees only their own approval. The first denies it from the dashboard
// API and the second approves it; their clients get the outcomes over MCP; the first demo outbox stays
// empty and the second gets the invoice exactly once, although two callers wait on the approval at the
// same time; and each workspace's decision log records its own decision.
//
// Negative cases: a visitor's dashboard cannot read or decide the other visitor's approval (404); a
// client cannot wait on the other workspace's approval; the denied forward never reaches the outbox;
// the approved one is not sent twice by two concurrent waiters.
import type { AddressInfo } from "net";
import http, { type Server as HttpServer } from "http";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, useTestDatabase } from "../test/db";
import {
  authorizeClient,
  newBrowserKey,
  redeemOk,
  secretFromLink,
  CSRF_HEADER,
  type BrowserSession,
} from "../test/demoFlow";
import { connectToGatepoint, type GatepointConnection } from "../../../examples/inbox-agent/src/gatepoint";

function listen(server: HttpServer): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

const databaseUrl = useTestDatabase();
const gatewayServer = http.createServer();
// Serves visitor one's Client ID Metadata Document, shaped like Claude's published one
// (https://claude.ai/oauth/mcp-oauth-client-metadata). Its host is allowed below as a dev CIMD host.
const CLAUDE_REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CIMD_PATH = "/oauth/mcp-oauth-client-metadata";
const cimdServer = http.createServer((req, res) => {
  if (req.url !== CIMD_PATH) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json" }).end(
    JSON.stringify({
      client_id: CIMD_URL,
      client_name: "Claude",
      redirect_uris: [CLAUDE_REDIRECT],
      grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  );
});
const [gatewayPort, cimdPort] = databaseUrl ? await Promise.all([listen(gatewayServer), listen(cimdServer)]) : [0, 0];
const CIMD_URL = `http://127.0.0.1:${cimdPort}${CIMD_PATH}`;
const BASE = `http://127.0.0.1:${gatewayPort}`;
const RESOURCE = `${BASE}/mcp`;
const CONTOSO = "demo-invoice-contoso";
const REVIEWER = "reviewer@outside.example";

process.env.CONNECTOR_MODE = "fake";
process.env.DEMO_MODE = "true";
process.env.GOOGLE_SIGNIN_FAKE = "false";
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";
process.env.PUBLIC_BASE_URL = BASE;
process.env.WEB_APP_URL = "https://demo.example.test";
process.env.RATE_LIMIT_OAUTH_PER_MIN = "10000";
process.env.RATE_LIMIT_PORTAL_AUTH_PER_MIN = "10000";
process.env.OAUTH_CIMD_DEV_ALLOW_HOSTS = `127.0.0.1:${cimdPort}`;

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { run: runCli } = await import("../cli/demo");
const { fakeGmailClientFor } = await import("../pipeline/connectors/gmail");

interface Visitor {
  invitationId: string;
  browser: BrowserSession;
  tenantId: string;
  connectionId: string;
  clientId: string;
  accessToken: string;
  agentId: string;
  mcp: GatepointConnection;
  approvalId: string;
  toolCallId: string;
}

describe.skipIf(!databaseUrl)("hosted demo end to end: two visitors, one denies, one approves (real database)", () => {
  let prisma: PrismaClient;
  const app = createApp({ logger: createLogger({ level: "silent" }) });
  gatewayServer.on("request", app);
  const connections: GatepointConnection[] = [];
  const visitors: Visitor[] = [];

  async function inviteFromCli(label: string): Promise<{ id: string; secret: string }> {
    const lines: string[] = [];
    await runCli(["invite", "--label", label], (line) => lines.push(line));
    const link = lines.map((line) => line.trim()).find((line) => line.startsWith("https://"))!;
    return { id: /^Invitation (\S+)/.exec(lines[0])![1], secret: secretFromLink(link) };
  }

  async function arrive(label: string, client: "claude" | "chatgpt"): Promise<Visitor> {
    const { id, secret } = await inviteFromCli(label);
    const { browser, body } = await redeemOk(app, { invitation: secret, browser_key: newBrowserKey(), client });
    const authorized = await authorizeClient(
      app,
      client === "claude"
        ? { browser, resource: RESOURCE, metadataDocumentUrl: CIMD_URL, redirectUri: CLAUDE_REDIRECT }
        : { browser, resource: RESOURCE, clientName: "ChatGPT" },
    );
    const mcp = await connectToGatepoint({ gatepointUrl: BASE, token: authorized.accessToken });
    connections.push(mcp);
    const connectionId = (await prisma.connection.findFirstOrThrow({ where: { tenantId: body.tenant_id } })).id;
    return {
      invitationId: id,
      browser,
      tenantId: body.tenant_id,
      connectionId,
      clientId: authorized.clientId,
      accessToken: authorized.accessToken,
      agentId: authorized.agentId,
      mcp,
      approvalId: "",
      toolCallId: "",
    };
  }

  const outbox = (visitor: Visitor) =>
    fakeGmailClientFor({ tenantId: visitor.tenantId, connectionId: visitor.connectionId }).sent;

  const dashboard = (visitor: Visitor) => ({
    get: (path: string) => request(app).get(path).set("Cookie", visitor.browser.cookie),
    post: (path: string) =>
      request(app).post(path).set("Cookie", visitor.browser.cookie).set(CSRF_HEADER, visitor.browser.csrf),
  });

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    visitors.push(await arrive("Visitor one", "claude"), await arrive("Visitor two", "chatgpt"));
  }, 60_000);

  afterAll(async () => {
    await Promise.all(connections.splice(0).map((connection) => connection.close()));
    await Promise.all([
      new Promise((resolve) => gatewayServer.close(resolve)),
      new Promise((resolve) => cimdServer.close(resolve)),
    ]);
    if (!prisma) return;
    await cleanupTenants(
      prisma,
      visitors.map((visitor) => visitor.tenantId),
    );
    await prisma.auditLog.deleteMany({ where: { tenantId: "system", eventType: { startsWith: "demo.invitation." } } });
    await prisma.demoInvitation.deleteMany({ where: { id: { in: visitors.map((visitor) => visitor.invitationId) } } });
    await prisma.oAuthClient.deleteMany({ where: { clientId: { in: visitors.map((visitor) => visitor.clientId) } } });
    await prisma.$disconnect();
  });

  it("gives each visitor a separate workspace and a client authorized through OAuth, shown as connected", async () => {
    const [one, two] = visitors;
    expect(one.tenantId).not.toBe(two.tenantId);
    expect(one.agentId).not.toBe(two.agentId);
    // Visitor one's client came in through its metadata document, despite the extra jwt-bearer grant.
    const registrations = await prisma.oAuthClient.findMany({
      where: { clientId: { in: [one.clientId, two.clientId] } },
      select: { clientId: true, registration: true },
    });
    expect(registrations.find((row) => row.clientId === one.clientId)?.registration).toBe("METADATA_DOCUMENT");
    expect(registrations.find((row) => row.clientId === two.clientId)?.registration).toBe("DYNAMIC");
    // connectToGatepoint made an authenticated /mcp request with the client's own token.
    for (const visitor of visitors) {
      const progress = await dashboard(visitor).get("/v1/demo/progress");
      expect(progress.body.connection).toMatchObject({ state: "connected", agent: { id: visitor.agentId } });
    }
  });

  it("lets each client read the seeded Contoso invoice of $1,240 with its own token", async () => {
    for (const visitor of visitors) {
      const search = await visitor.mcp.call("gmail_search_messages", { query: "Contoso Cloud invoice" });
      expect(search.outcome).toBe("executed");
      const ids = (search.structured as { messages: Array<{ id: string }> }).messages.map((message) => message.id);
      expect(ids).toContain(CONTOSO);
      const read = await visitor.mcp.call("gmail_get_message", { messageId: CONTOSO });
      expect(read.outcome).toBe("executed");
      expect(read.text).toContain("USD 1,240.00");
      expect(read.text).toContain("INV-0088.pdf");
    }
  });

  it("holds each forward for its own visitor, who sees only their own approval", async () => {
    for (const visitor of visitors) {
      const forward = await visitor.mcp.call("gmail_forward", { messageId: CONTOSO, to: [REVIEWER] });
      expect(forward.outcome).toBe("approval_pending");
      visitor.approvalId = forward.structured!.approval_id as string;
      const approval = await prisma.approval.findUniqueOrThrow({ where: { id: visitor.approvalId } });
      expect(approval).toMatchObject({ tenantId: visitor.tenantId, agentId: visitor.agentId, status: "PENDING" });
      visitor.toolCallId = approval.toolCallId!;
      expect(outbox(visitor)).toHaveLength(0);
    }

    const [one, two] = visitors;
    for (const [me, other] of [
      [one, two],
      [two, one],
    ]) {
      const progress = await dashboard(me).get("/v1/demo/progress");
      expect(progress.body.forward).toMatchObject({ approval_id: me.approvalId, status: "waiting" });
      const list = await dashboard(me).get("/v1/dashboard/approvals");
      expect(list.body.approvals.map((item: { id: string }) => item.id)).toEqual([me.approvalId]);
      expect((await dashboard(me).get(`/v1/dashboard/approvals/${other.approvalId}`)).status).toBe(404);
      // Nor can a visitor decide the other's call, or their client wait on it.
      expect((await dashboard(me).post(`/v1/dashboard/tool-calls/${other.toolCallId}/deny`)).status).toBe(404);
      const foreign = await me.mcp.call("gatepoint_await_approval", { approval_id: other.approvalId });
      expect(foreign.outcome).toBe("error");
      expect(foreign.text).toContain("There is no approval with that approval_id for you");
    }
    expect(
      await prisma.approval.count({ where: { id: { in: [one.approvalId, two.approvalId] }, status: "PENDING" } }),
    ).toBe(2);
  });

  it("visitor one denies: the client hears it over MCP, the outbox stays empty, the decision is in the log", async () => {
    const [one] = visitors;
    expect((await dashboard(one).post(`/v1/dashboard/tool-calls/${one.toolCallId}/deny`)).status).toBe(200);

    const outcome = await one.mcp.call("gatepoint_await_approval", { approval_id: one.approvalId });
    expect(outcome.outcome).toBe("denied");
    expect(outcome.text).toMatch(/denied/i);
    expect(outbox(one)).toHaveLength(0);

    expect((await dashboard(one).get("/v1/demo/progress")).body.forward.status).toBe("denied");
    const log = (await dashboard(one).get("/v1/dashboard/audit")).body.entries as Array<{
      kind: string;
      toolCallId: string | null;
      payload: Record<string, unknown>;
    }>;
    const decided = log.find((entry) => entry.kind === "approval.decided" && entry.toolCallId === one.toolCallId);
    expect(decided?.payload).toMatchObject({ decision: "denied" });
    expect(log.some((entry) => entry.kind === "call.executed" && entry.toolCallId === one.toolCallId)).toBe(false);
    expect((await dashboard(one).get("/v1/dashboard/audit/verify")).body.ok).toBe(true);
  });

  it("visitor two approves: two waiting callers, one send, recorded in visitor two's log only", async () => {
    const [one, two] = visitors;
    expect((await dashboard(two).post(`/v1/dashboard/tool-calls/${two.toolCallId}/approve`)).status).toBe(200);

    // The chat client waits on the approval from two MCP sessions at the same moment.
    const second = await connectToGatepoint({ gatepointUrl: BASE, token: two.accessToken });
    connections.push(second);
    const [first, again] = await Promise.all([
      two.mcp.call("gatepoint_await_approval", { approval_id: two.approvalId }),
      second.call("gatepoint_await_approval", { approval_id: two.approvalId }),
    ]);
    // One waiter runs it; the other either sees the stored result or, if the send was still in
    // flight when its hold ran out, says it is approved and running (never "executed" before it is).
    const outcomes = [first.outcome, again.outcome];
    expect(outcomes).toContain("executed");
    for (const outcome of outcomes) expect(["executed", "approved_running"]).toContain(outcome);

    const sent = outbox(two);
    expect(sent).toHaveLength(1);
    expect(sent[0].email.to).toContain(REVIEWER);
    expect(sent[0].attachments.map((attachment) => attachment.filename)).toEqual(["INV-0088.pdf"]);
    // Asking again returns the stored result and sends nothing more.
    const later = await two.mcp.call("gatepoint_await_approval", { approval_id: two.approvalId });
    expect(later.outcome).toBe("executed");
    expect(outbox(two)).toHaveLength(1);
    expect(outbox(one)).toHaveLength(0);

    expect((await dashboard(two).get("/v1/demo/progress")).body.forward.status).toBe("executed");
    const log = (await dashboard(two).get("/v1/dashboard/audit")).body.entries as Array<{
      kind: string;
      toolCallId: string | null;
      payload: Record<string, unknown>;
    }>;
    expect(
      log.find((entry) => entry.kind === "approval.decided" && entry.toolCallId === two.toolCallId)?.payload,
    ).toMatchObject({
      decision: "approved",
    });
    expect(log.filter((entry) => entry.kind === "call.executed" && entry.toolCallId === two.toolCallId)).toHaveLength(
      1,
    );
    // Visitor one's log has none of visitor two's call.
    const oneLog = (await dashboard(one).get("/v1/dashboard/audit")).body.entries as Array<{
      toolCallId: string | null;
    }>;
    expect(oneLog.some((entry) => entry.toolCallId === two.toolCallId)).toBe(false);
  });
});
