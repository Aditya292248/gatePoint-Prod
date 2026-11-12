// executeAction with CONNECTOR_MODE=real end to end: a stored Connection with a vaulted
// refresh token, the real getGoogleAccessToken against a local fake of Google's token
// endpoint (test/fakeGoogle.ts), and the real Gmail REST client against a local fake of the
// Gmail API (test/fakeGmailApi.ts). No module is mocked and nothing reaches Google.
//
// Negative cases: invalid_grant fails the call as connection_required and marks the
// Connection ERROR, after which calls are refused up front; a 401 from Gmail is retried once
// with a fresh token. The log scrubber checks that no token the fake issued appears in any log
// line (gateway logger at trace level, console output), ToolCall row or AuditLog row.
import { randomBytes, randomUUID } from "crypto";
import { DEMO_INJECTION_MESSAGE_ID, demoMailbox, FakeGmailClient, GMAIL_SCOPES } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";
import { FakeGmailApi } from "../test/fakeGmailApi";
import { FakeGoogle } from "../test/fakeGoogle";

const CLIENT_ID = "exec-client.apps.googleusercontent.com";
const CLIENT_SECRET = "exec-client-secret";
const REDIRECT_URI = "http://localhost:3000/v1/connections/google/callback";
const SCOPES = [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send];

const google = new FakeGoogle(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
await google.listen();
const mailbox = new FakeGmailClient();
mailbox.seed(demoMailbox());
const gmail = new FakeGmailApi(mailbox, (token) => google.isAccessToken(token));
await gmail.listen();

process.env.CONNECTOR_MODE = "real";
process.env.GMAIL_API_URL = gmail.baseUrl;
process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
process.env.GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
process.env.GOOGLE_REDIRECT_URI = REDIRECT_URI;
process.env.GOOGLE_AUTH_URL = `${google.baseUrl}/auth`;
process.env.GOOGLE_TOKEN_URL = `${google.baseUrl}/token`;
process.env.GOOGLE_REVOKE_URL = `${google.baseUrl}/revoke`;
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

// Everything the gateway logger writes, at its most verbose level.
const logLines: string[] = [];
const { createLogger } = await import("../lib/logger");
const log = createLogger({ level: "trace", destination: { write: (line: string) => logLines.push(line) } });

const { executeAction, ExecuteActionError } = await import("./executeAction");
const { clearGoogleAccessTokenCache } = await import("../connections/google");
const { putCredential } = await import("../vault");

describe.skipIf(!databaseUrl)("executeAction with the real Gmail client (fake Google, fake Gmail API)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let agentId: string;
  const consoleLines: string[] = [];

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "exec-real");
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { verifiedDomains: ["acme.com"] } });
    agentId = randomUUID();
    await prisma.agent.create({ data: { id: agentId, tenantId: t.tenantId, name: "exec-real-agent" } });
    const identifier = `allow-${randomBytes(4).toString("hex")}`;
    await prisma.policy.create({
      data: {
        tenantId: t.tenantId,
        agentId,
        policyIdentifier: identifier,
        version: 1,
        name: identifier,
        schemaVersion: "2024-05-01",
        policyJson: {
          policy_id: identifier,
          schema_version: "2024-05-01",
          name: identifier,
          scope: { tenant_id: t.tenantId, surface: "connector", agent_id: agentId, tool_id: "*" },
          default_effect: "allow",
          rules: [],
        },
      },
    });

    // Capture console output too: the policy engine and audit fallback write there.
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleLines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
      });
    }
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
    await Promise.all([google.close(), gmail.close()]);
  });

  beforeEach(() => {
    clearGoogleAccessTokenCache();
    gmail.requests.length = 0;
  });

  /** A user with an ACTIVE Gmail connection whose refresh token is in the vault. */
  async function connectedUser(): Promise<{ userId: string; connectionId: string; refreshToken: string }> {
    const user = await prisma.portalUser.create({
      data: { email: `real-${randomBytes(4).toString("hex")}@example.test`, passwordHash: "x" },
    });
    await prisma.tenantMembership.create({ data: { tenantId: t.tenantId, userId: user.id, role: "VIEWER" } });
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: user.id,
        connectorId: "gmail",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: SCOPES,
      },
    });
    const refreshToken = google.issueRefreshToken(SCOPES.join(" "));
    await putCredential({
      tenantId: t.tenantId,
      ownerType: "connection",
      ownerId: connection.id,
      secret: { refreshToken, scope: SCOPES.join(" ") },
    });
    return { userId: user.id, connectionId: connection.id, refreshToken };
  }

  const run = (userId: string, actionId: string, args: unknown) =>
    executeAction({ tenantId: t.tenantId, agentId, userId, actionId, args }, { log });

  it("searches, reads and forwards through Gmail's REST API with a refreshed access token", async () => {
    const { userId, connectionId } = await connectedUser();

    const search = await run(userId, "gmail.search_messages", { query: "invoice", maxResults: 5 });
    expect(search.status).toBe("succeeded");
    const read = await run(userId, "gmail.get_message", { messageId: DEMO_INJECTION_MESSAGE_ID });
    expect(read).toMatchObject({ status: "succeeded", result: { subject: "Invoice INV-2041 for October" } });
    const sentBefore = mailbox.sent.length;
    const forwarded = await run(userId, "gmail.forward", {
      messageId: DEMO_INJECTION_MESSAGE_ID,
      to: ["dan@acme.com"],
    });
    expect(forwarded).toMatchObject({ status: "succeeded", result: { attachmentCount: 1 } });

    // The forward fetched the raw original and sent a rebuilt message with the attachment.
    expect(mailbox.sent).toHaveLength(sentBefore + 1);
    expect(mailbox.sent.at(-1)!.attachments.map((a) => a.filename)).toEqual(["INV-2041.pdf"]);
    expect(gmail.requests.slice(-2).map((r) => [r.method, r.path, r.query.format?.[0]])).toEqual([
      ["GET", `/gmail/v1/users/me/messages/${DEMO_INJECTION_MESSAGE_ID}`, "raw"],
      ["POST", "/gmail/v1/users/me/messages/send", undefined],
    ]);

    // One refresh served all three calls (the token is cached in memory), and every Gmail
    // request carried that token.
    expect(google.requestsTo("/token", "refresh_token")).toHaveLength(1);
    const bearers = new Set(gmail.requests.map((r) => r.bearer));
    expect(bearers.size).toBe(1);
    expect(google.isAccessToken([...bearers][0]!)).toBe(true);

    const connection = await prisma.connection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(connection.lastUsedAt).not.toBeNull();
  });

  it("refreshes the token and retries once when Gmail answers 401", async () => {
    const { userId } = await connectedUser();
    await run(userId, "gmail.get_message", { messageId: DEMO_INJECTION_MESSAGE_ID });
    const first = gmail.requests.at(-1)!.bearer!;
    gmail.rejectTokenOnce(first);

    const outcome = await run(userId, "gmail.get_message", { messageId: DEMO_INJECTION_MESSAGE_ID });

    expect(outcome.status).toBe("succeeded");
    const [rejected, retried] = gmail.requests.slice(-2).map((r) => r.bearer);
    expect(rejected).toBe(first);
    expect(retried).not.toBe(first);
    expect(google.isAccessToken(retried!)).toBe(true);
  });

  it("fails as connection_required on invalid_grant, marks the connection ERROR, then refuses up front", async () => {
    const { userId, connectionId, refreshToken } = await connectedUser();
    google.rejectRefreshToken(refreshToken);
    const gmailRequests = gmail.requests.length;

    const outcome = await run(userId, "gmail.search_messages", {});

    expect(outcome).toMatchObject({ status: "failed", code: "connection_required" });
    expect(gmail.requests).toHaveLength(gmailRequests);
    const connection = await prisma.connection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(connection.status).toBe("ERROR");
    const call = await prisma.toolCall.findUniqueOrThrow({ where: { id: outcome.toolCallId } });
    expect(call).toMatchObject({ status: "FAILED", errorCode: "connection_required" });

    const again = await run(userId, "gmail.search_messages", {}).catch((e: unknown) => e);
    expect(again).toBeInstanceOf(ExecuteActionError);
    expect(again).toMatchObject({ code: "connection_required", details: { reason: "error" } });
  });

  // Runs last, over everything the tests above logged and stored.
  it("never logs or stores an access or refresh token", async () => {
    const secrets = google.issuedSecrets;
    expect(secrets.filter((s) => s.startsWith("fake-access-")).length).toBeGreaterThan(1);
    expect(secrets.filter((s) => s.startsWith("fake-refresh-")).length).toBeGreaterThan(1);
    expect(logLines.length).toBeGreaterThan(0);

    const [toolCalls, auditLogs, connections] = await Promise.all([
      prisma.toolCall.findMany({ where: { tenantId: t.tenantId } }),
      prisma.auditLog.findMany({ where: { tenantId: t.tenantId } }),
      prisma.connection.findMany({ where: { tenantId: t.tenantId } }),
    ]);
    expect(toolCalls.length).toBeGreaterThan(3);
    const haystacks = {
      logs: logLines.join("\n"),
      console: consoleLines.join("\n"),
      toolCalls: JSON.stringify(toolCalls),
      auditLogs: JSON.stringify(auditLogs),
      connections: JSON.stringify(connections),
    };
    for (const [where, text] of Object.entries(haystacks)) {
      for (const secret of secrets) {
        expect(text.includes(secret), `${where} contains an issued token`).toBe(false);
      }
    }
  });
});
