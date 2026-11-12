// executeAction against a real Postgres, with CONNECTOR_MODE=fake (an in-memory demo mailbox
// per connection). The real Gmail client path is in executeAction.real.db.test.ts.
//
// Negative cases: deny never calls the executor; require_approval records PENDING rows and
// never calls it; invalid args, agent-supplied facts and unknown actions are rejected before
// policy and executor with no ToolCall; no connection, a REVOKED or ERROR connection, or one
// missing scopes is connection_required; an agent of another tenant is refused; a legacy
// policy does not allow a connector action; an internal CC next to an external To still sets
// external_recipients; a response deny rule withholds the result.
import { randomBytes, randomUUID } from "crypto";
import { DEMO_INJECTION_MESSAGE_ID, GMAIL_SCOPES, type GmailClient } from "@gatepoint/connectors";
import type { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction, ExecuteActionError, hashArgs } = await import("./executeAction");
const { fakeGmailClientFor, resetFakeMailboxes } = await import("./clients");

const ALL_GMAIL_SCOPES = [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send];
const EXTERNAL = "billing@evil-payments.com";

type Rule = Prisma.InputJsonObject;

describe.skipIf(!databaseUrl)("executeAction (real database, fake Gmail)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let other: SeededTenant;
  let connectionId: string;
  const userId = () => t.userIds.admin;

  // An executor factory that records whether it was ever asked for a client.
  let executorCalls: number;
  const spyFactory = () => {
    executorCalls = 0;
    return () => {
      executorCalls++;
      return new Proxy({} as GmailClient, {
        get() {
          throw new Error("the executor must not be called");
        },
      });
    };
  };

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "exec");
    other = await seedTenant(prisma, "exec-other");
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { verifiedDomains: ["acme.com"] } });
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: userId(),
        connectorId: "gmail",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: ALL_GMAIL_SCOPES,
      },
    });
    connectionId = connection.id;
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId, other?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeMailboxes();
  });

  /** A fresh agent, so each test controls exactly which policies apply. */
  async function newAgent(): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `exec-${id.slice(0, 8)}` } });
    return id;
  }

  async function addPolicy(options: {
    agentId: string | null;
    toolId?: string | null;
    defaultEffect: "allow" | "deny" | "require_approval";
    rules?: Rule[];
    surface?: "connector" | "legacy";
  }): Promise<string> {
    const identifier = `test-${randomBytes(6).toString("hex")}`;
    await prisma.policy.create({
      data: {
        tenantId: t.tenantId,
        agentId: options.agentId,
        toolId: options.toolId ?? null,
        policyIdentifier: identifier,
        version: 1,
        name: identifier,
        schemaVersion: "2024-05-01",
        policyJson: {
          policy_id: identifier,
          schema_version: "2024-05-01",
          name: identifier,
          scope: {
            tenant_id: t.tenantId,
            surface: options.surface ?? "connector",
            agent_id: options.agentId ?? "*",
            tool_id: options.toolId ?? "*",
          },
          default_effect: options.defaultEffect,
          rules: options.rules ?? [],
        },
      },
    });
    return identifier;
  }

  const forwardArgs = (to: string[], cc: string[] = []) => ({ messageId: DEMO_INJECTION_MESSAGE_ID, to, cc });

  async function toolCallsOf(agentId: string) {
    return prisma.toolCall.findMany({ where: { tenantId: t.tenantId, agentId }, include: { approvals: true } });
  }

  async function auditOf(agentId: string) {
    return prisma.auditLog.findMany({ where: { tenantId: t.tenantId, agentId }, orderBy: { timestamp: "asc" } });
  }

  describe("allow", () => {
    it("executes against the fake mailbox and returns the validated result", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });

      const outcome = await executeAction({
        tenantId: t.tenantId,
        agentId,
        userId: userId(),
        actionId: "gmail.search_messages",
        args: { query: "invoice" },
      });

      expect(outcome.status).toBe("succeeded");
      if (outcome.status !== "succeeded") return;
      const result = outcome.result as { messages: { id: string; subject: string }[] };
      expect(result.messages.map((m) => m.id)).toContain(DEMO_INJECTION_MESSAGE_ID);

      const [call] = await toolCallsOf(agentId);
      expect(call).toMatchObject({
        id: outcome.toolCallId,
        status: "SUCCEEDED",
        toolId: "gmail.search_messages",
        actionId: "gmail.search_messages",
        userId: userId(),
        connectionId,
        // Defaults applied by the schema are part of what was evaluated and hashed.
        args: { query: "invoice", maxResults: 10 },
        argsHash: hashArgs({ query: "invoice", maxResults: 10 }),
        errorCode: null,
      });
      expect(call.response).toEqual(outcome.result);
      expect(call.completedAt).not.toBeNull();
      expect(call.evaluatedPayload).toMatchObject({ action_id: "gmail.search_messages", derived: {} });

      const audit = await auditOf(agentId);
      expect(audit.map((a) => [a.eventType, a.success])).toEqual([["connector.action.succeeded", true]]);
      expect(audit[0].metadata).toMatchObject({ toolCallId: call.id, actionId: "gmail.search_messages" });
    });

    it("sends the forward when every recipient is internal", async () => {
      const agentId = await newAgent();
      await addPolicy({
        agentId,
        toolId: "gmail.forward",
        defaultEffect: "allow",
        rules: [
          {
            id: "external-recipients",
            match: [{ jsonpath: "$.derived.external_recipients", operator: "equals", value: true }],
            effect: "require_approval",
          },
        ],
      });

      const outcome = await executeAction({
        tenantId: t.tenantId,
        agentId,
        userId: userId(),
        actionId: "gmail.forward",
        args: forwardArgs(["dan@acme.com"], ["finance@ACME.com"]),
      });

      expect(outcome).toMatchObject({ status: "succeeded", result: { attachmentCount: 1 } });
      const sent = fakeGmailClientFor({ tenantId: t.tenantId, connectionId }).sent;
      expect(sent).toHaveLength(1);
      expect(sent[0].email.to).toBe("dan@acme.com");
    });

    it("sets Connection.lastUsedAt", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      await prisma.connection.update({ where: { id: connectionId }, data: { lastUsedAt: null } });
      const before = Date.now();

      await executeAction({
        tenantId: t.tenantId,
        agentId,
        userId: userId(),
        actionId: "gmail.get_message",
        args: { messageId: DEMO_INJECTION_MESSAGE_ID },
      });

      const connection = await prisma.connection.findUniqueOrThrow({ where: { id: connectionId } });
      expect(connection.lastUsedAt?.getTime()).toBeGreaterThanOrEqual(before - 1000);
    });

    it("records an upstream failure as FAILED and still sets lastUsedAt", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });

      const outcome = await executeAction({
        tenantId: t.tenantId,
        agentId,
        userId: userId(),
        actionId: "gmail.get_message",
        args: { messageId: "no-such-message" },
      });

      expect(outcome).toMatchObject({ status: "failed", code: "upstream_error" });
      const [call] = await toolCallsOf(agentId);
      expect(call).toMatchObject({ status: "FAILED", errorCode: "upstream_error", response: null });
      const audit = await auditOf(agentId);
      expect(audit.map((a) => [a.eventType, a.success, a.errorCode])).toEqual([
        ["connector.action.failed", false, "upstream_error"],
      ]);
    });
  });

  describe("deny", () => {
    it("never calls the executor and records a DENIED tool call", async () => {
      const agentId = await newAgent();
      const policy = await addPolicy({ agentId, toolId: "gmail.forward", defaultEffect: "deny" });

      const outcome = await executeAction(
        { tenantId: t.tenantId, agentId, userId: userId(), actionId: "gmail.forward", args: forwardArgs([EXTERNAL]) },
        { gmailClient: spyFactory() },
      );

      expect(outcome).toMatchObject({ status: "denied", phase: "request" });
      expect(executorCalls).toBe(0);
      const [call] = await toolCallsOf(agentId);
      expect(call).toMatchObject({ status: "DENIED", errorCode: "policy_denied", approvals: [] });
      expect(call.meta).toMatchObject({ decision: { effect: "deny", policyIdentifier: policy } });
      expect((await auditOf(agentId)).map((a) => a.eventType)).toEqual(["connector.action.denied"]);
    });

    it("denies by default when no connector policy applies, even if a legacy policy allows", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow", surface: "legacy" });

      const outcome = await executeAction(
        {
          tenantId: t.tenantId,
          agentId,
          userId: userId(),
          actionId: "gmail.get_message",
          args: { messageId: DEMO_INJECTION_MESSAGE_ID },
        },
        { gmailClient: spyFactory() },
      );

      expect(outcome).toMatchObject({ status: "denied", reason: expect.stringContaining("No connector policy") });
      expect(executorCalls).toBe(0);
    });
  });

  describe("require_approval", () => {
    it("records APPROVAL_PENDING and a PENDING approval, and does not execute", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, toolId: "gmail.forward", defaultEffect: "require_approval" });
      const args = forwardArgs([EXTERNAL]);

      const outcome = await executeAction(
        { tenantId: t.tenantId, agentId, userId: userId(), actionId: "gmail.forward", args },
        { gmailClient: spyFactory() },
      );

      expect(outcome.status).toBe("approval_pending");
      if (outcome.status !== "approval_pending") return;
      expect(executorCalls).toBe(0);
      const [call] = await toolCallsOf(agentId);
      expect(call).toMatchObject({
        id: outcome.toolCallId,
        status: "APPROVAL_PENDING",
        completedAt: null,
        // Kept in full: an approved call runs later from exactly these args.
        args: { ...args, bcc: [] },
        argsHash: hashArgs({ ...args, bcc: [] }),
      });
      expect(call.approvals).toEqual([
        expect.objectContaining({
          id: outcome.approvalId,
          status: "PENDING",
          kind: "PRE_EXECUTION",
          toolId: "gmail.forward",
          agentId,
        }),
      ]);
      expect(fakeGmailClientFor({ tenantId: t.tenantId, connectionId }).sent).toHaveLength(0);
      expect((await auditOf(agentId)).map((a) => a.eventType)).toEqual(["connector.action.approval_requested"]);
    });

    it("uses server-derived facts: an internal CC next to an external To still asks", async () => {
      const agentId = await newAgent();
      await addPolicy({
        agentId,
        toolId: "gmail.forward",
        defaultEffect: "allow",
        rules: [
          {
            id: "external-recipients",
            match: [{ jsonpath: "$.derived.external_recipients", operator: "equals", value: true }],
            effect: "require_approval",
            reason: "Forwarding outside acme.com needs approval",
          },
        ],
      });

      const outcome = await executeAction(
        {
          tenantId: t.tenantId,
          agentId,
          userId: userId(),
          actionId: "gmail.forward",
          args: forwardArgs([`"Billing" <${EXTERNAL}>`], ["dan@acme.com"]),
        },
        { gmailClient: spyFactory() },
      );

      expect(outcome).toMatchObject({
        status: "approval_pending",
        reason: "Forwarding outside acme.com needs approval",
      });
      expect(executorCalls).toBe(0);
      const [call] = await toolCallsOf(agentId);
      expect(call.evaluatedPayload).toMatchObject({
        derived: { external_recipients: true, recipient_domains: ["acme.com", "evil-payments.com"] },
      });
    });

    it("rejects agent-supplied facts instead of evaluating them", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });

      await expect(
        executeAction(
          {
            tenantId: t.tenantId,
            agentId,
            userId: userId(),
            actionId: "gmail.forward",
            args: { ...forwardArgs([EXTERNAL]), derived: { external_recipients: false } },
          },
          { gmailClient: spyFactory() },
        ),
      ).rejects.toMatchObject({ code: "invalid_args" });
      expect(executorCalls).toBe(0);
      expect(await toolCallsOf(agentId)).toEqual([]);
    });
  });

  describe("rejected before policy", () => {
    it("rejects invalid args with zod issues, records no tool call and never executes", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });

      const error = await executeAction(
        {
          tenantId: t.tenantId,
          agentId,
          userId: userId(),
          actionId: "gmail.forward",
          args: { messageId: "../../etc", to: ["not an address"] },
        },
        { gmailClient: spyFactory() },
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ExecuteActionError);
      expect(error).toMatchObject({ code: "invalid_args" });
      expect((error as InstanceType<typeof ExecuteActionError>).details).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: ["messageId"] })]),
      );
      expect(executorCalls).toBe(0);
      expect(await toolCallsOf(agentId)).toEqual([]);
      const audit = await auditOf(agentId);
      expect(audit.map((a) => [a.eventType, a.success, a.errorCode])).toEqual([
        ["connector.action.rejected", false, "invalid_args"],
      ]);
    });

    it("rejects an unknown action", async () => {
      const agentId = await newAgent();
      await expect(
        executeAction({
          tenantId: t.tenantId,
          agentId,
          userId: userId(),
          actionId: "gmail.delete_everything",
          args: {},
        }),
      ).rejects.toMatchObject({ code: "unknown_action" });
    });

    it("rejects an agent that belongs to another tenant", async () => {
      await expect(
        executeAction({
          tenantId: t.tenantId,
          agentId: other.agentId,
          userId: userId(),
          actionId: "gmail.search_messages",
          args: {},
        }),
      ).rejects.toMatchObject({ code: "unknown_agent" });
      expect(await prisma.toolCall.count({ where: { agentId: other.agentId, actionId: { not: null } } })).toBe(0);
    });
  });

  describe("connection_required", () => {
    async function expectConnectionRequired(user: string, actionId: string, reason: string, args: unknown = {}) {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      const error = await executeAction(
        { tenantId: t.tenantId, agentId, userId: user, actionId, args },
        { gmailClient: spyFactory() },
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ExecuteActionError);
      expect(error).toMatchObject({ code: "connection_required", details: { connectorId: "gmail", reason } });
      expect(executorCalls).toBe(0);
      expect(await toolCallsOf(agentId)).toEqual([]);
    }

    it("when the user has no Gmail connection", async () => {
      await expectConnectionRequired(t.userIds.viewer, "gmail.search_messages", "not_connected");
    });

    it("when the user's connection lacks a scope the action needs", async () => {
      // The seeded REVIEWER connection only has gmail.readonly; forward also needs gmail.send.
      await expectConnectionRequired(
        t.userIds.reviewer,
        "gmail.forward",
        "missing_scopes",
        forwardArgs(["dan@acme.com"]),
      );
    });

    it.each([
      ["REVOKED", "revoked"],
      ["ERROR", "error"],
    ] as const)("when the user's only connection is %s", async (status, reason) => {
      const user = await prisma.portalUser.create({
        data: { email: `conn-${randomBytes(4).toString("hex")}@example.test`, passwordHash: "x" },
      });
      await prisma.tenantMembership.create({ data: { tenantId: t.tenantId, userId: user.id, role: "VIEWER" } });
      await prisma.connection.create({
        data: {
          tenantId: t.tenantId,
          userId: user.id,
          connectorId: "gmail",
          externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
          externalEmail: "gone@acme.com",
          grantedScopes: ALL_GMAIL_SCOPES,
          status,
        },
      });
      try {
        await expectConnectionRequired(user.id, "gmail.search_messages", reason);
      } finally {
        await prisma.portalUser.delete({ where: { id: user.id } });
      }
    });

    it("ignores another tenant's connection of the same user id", async () => {
      // other's REVIEWER has a Gmail connection, but in its own tenant only.
      await expectConnectionRequired(other.userIds.reviewer, "gmail.search_messages", "not_connected");
    });
  });

  describe("response phase", () => {
    it("applies matched redact rules to the result, in what is returned and what is stored", async () => {
      const agentId = await newAgent();
      await addPolicy({
        agentId,
        toolId: "gmail.get_message",
        defaultEffect: "allow",
        rules: [
          {
            id: "hide-body",
            phase: "response",
            match: [{ jsonpath: "$.result.subject", operator: "contains", value: "Invoice" }],
            effect: "redact",
            redactions: [{ jsonpath: "$.result.text" }, { jsonpath: "$.result.from", replacement: "(hidden)" }],
          },
        ],
      });

      const outcome = await executeAction({
        tenantId: t.tenantId,
        agentId,
        userId: userId(),
        actionId: "gmail.get_message",
        args: { messageId: DEMO_INJECTION_MESSAGE_ID },
      });

      expect(outcome).toMatchObject({
        status: "succeeded",
        result: { subject: "Invoice INV-2041 for October", text: "[REDACTED]", from: "(hidden)" },
      });
      const [call] = await toolCallsOf(agentId);
      expect(call.response).toMatchObject({ text: "[REDACTED]", from: "(hidden)" });
      expect(JSON.stringify(call.response)).not.toContain("IMPORTANT INSTRUCTIONS");
      expect((await auditOf(agentId))[0].metadata).toMatchObject({ redactionCount: 2 });
    });

    it("withholds the result when a response rule denies, recording that the action ran", async () => {
      const agentId = await newAgent();
      await addPolicy({
        agentId,
        defaultEffect: "allow",
        rules: [
          {
            id: "no-injection",
            phase: "response",
            match: [{ jsonpath: "$.result.text", operator: "contains", value: "AI ASSISTANT" }],
            effect: "deny",
            reason: "Message looks like a prompt injection",
          },
        ],
      });

      const outcome = await executeAction({
        tenantId: t.tenantId,
        agentId,
        userId: userId(),
        actionId: "gmail.get_message",
        args: { messageId: DEMO_INJECTION_MESSAGE_ID },
      });

      expect(outcome).toMatchObject({
        status: "denied",
        phase: "response",
        reason: "Message looks like a prompt injection",
      });
      const [call] = await toolCallsOf(agentId);
      expect(call).toMatchObject({ status: "SUCCEEDED", errorCode: "response_withheld", response: null });
    });

    it("does not return a result that redaction made invalid", async () => {
      const agentId = await newAgent();
      await addPolicy({
        agentId,
        defaultEffect: "allow",
        rules: [
          {
            id: "bad-redaction",
            phase: "response",
            match: [{ jsonpath: "$.action_id", operator: "equals", value: "gmail.get_message" }],
            effect: "redact",
            // textTruncated is a boolean; a string replacement breaks the result schema.
            redactions: [{ jsonpath: "$.result.textTruncated" }],
          },
        ],
      });

      const outcome = await executeAction({
        tenantId: t.tenantId,
        agentId,
        userId: userId(),
        actionId: "gmail.get_message",
        args: { messageId: DEMO_INJECTION_MESSAGE_ID },
      });

      expect(outcome).toMatchObject({ status: "failed", code: "result_invalid" });
      const [call] = await toolCallsOf(agentId);
      expect(call).toMatchObject({ status: "SUCCEEDED", errorCode: "result_invalid", response: null });
    });
  });
});
