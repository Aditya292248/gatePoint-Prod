// The approval cap against a real Postgres, with CONNECTOR_MODE=fake. The caps are lowered to
// 3 pending approvals per agent and 5 per tenant so the tests can fill them.
//
// Negative cases: at the per-agent cap the next Ask call is denied with
// too_many_pending_approvals, no Approval row is created and the executor is never asked for a
// client (nothing is sent); the per-tenant cap denies an agent that has none pending; parallel
// Ask calls at cap - 1 create exactly one more approval (per agent and per tenant); approvals of
// another tenant never count. Expired and decided approvals free their slot.
import { randomUUID } from "crypto";
import { DEMO_INJECTION_MESSAGE_ID, GMAIL_SCOPES, type GmailClient } from "@gatepoint/connectors";
import { ApprovalStatus, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
process.env.APPROVAL_CAP_PER_AGENT = "3";
process.env.APPROVAL_CAP_PER_TENANT = "5";
const databaseUrl = useTestDatabase();

const { executeAction } = await import("./executeAction");
const { TOO_MANY_PENDING_APPROVALS } = await import("./approvalCap");
const { outcomeResult } = await import("../mcp/results");
const { verifyChain } = await import("../audit/chain");

interface Workspace {
  tenantId: string;
  userId: string;
  /** A fresh agent of this tenant; a tenant-wide rule sets gmail.forward to Ask for every agent. */
  newAgent: () => Promise<string>;
}

describe.skipIf(!databaseUrl)("approval cap (real database, fake Gmail)", () => {
  let prisma: PrismaClient;
  const tenantIds: string[] = [];

  // Fails the test if the executor is ever asked for a client: an Ask call must never run.
  let executorCalls = 0;
  const neverExecute = () => {
    executorCalls++;
    return new Proxy({} as GmailClient, {
      get() {
        throw new Error("the executor must not be called");
      },
    });
  };

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, tenantIds);
      await prisma.$disconnect();
    }
  });

  /** A tenant with no pending approvals, a Gmail connection and gmail.forward set to Ask. */
  async function newWorkspace(label: string): Promise<Workspace> {
    const seeded = await seedTenant(prisma, label, 0);
    tenantIds.push(seeded.tenantId);
    const userId = seeded.userIds.reviewer;
    await prisma.connection.update({
      where: { id: seeded.connectionId },
      data: { grantedScopes: [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send] },
    });
    const identifier = `ask-forward-${randomUUID().slice(0, 8)}`;
    await prisma.policy.create({
      data: {
        tenantId: seeded.tenantId,
        agentId: null,
        toolId: "gmail.forward",
        policyIdentifier: identifier,
        version: 1,
        name: identifier,
        schemaVersion: "2024-05-01",
        policyJson: {
          policy_id: identifier,
          schema_version: "2024-05-01",
          name: identifier,
          scope: { tenant_id: seeded.tenantId, agent_id: "*", tool_id: "gmail.forward" },
          default_effect: "require_approval",
          rules: [],
        },
      },
    });
    return {
      tenantId: seeded.tenantId,
      userId,
      newAgent: async () => {
        const id = randomUUID();
        await prisma.agent.create({ data: { id, tenantId: seeded.tenantId, name: `cap-${id.slice(0, 8)}` } });
        return id;
      },
    };
  }

  const forward = (w: Workspace, agentId: string, to = "billing@evil-payments.com") =>
    executeAction(
      {
        tenantId: w.tenantId,
        agentId,
        userId: w.userId,
        actionId: "gmail.forward",
        args: { messageId: DEMO_INJECTION_MESSAGE_ID, to: [to] },
      },
      { clients: { gmail: neverExecute } },
    );

  /** Makes `count` Ask calls one after another; each must be held for approval. */
  async function fill(w: Workspace, agentId: string, count: number) {
    for (let i = 0; i < count; i++) {
      expect((await forward(w, agentId)).status).toBe("approval_pending");
    }
  }

  // Opens pooled connections up front, so parallel calls really overlap instead of queueing
  // behind connection setup (which hides a missing lock).
  const warmPool = (connections: number) =>
    Promise.all(Array.from({ length: connections }, () => prisma.$executeRaw`SELECT pg_sleep(0.05)`));

  const pendingApprovals = (tenantId: string, agentId?: string) =>
    prisma.approval.count({
      where: {
        tenantId,
        ...(agentId ? { agentId } : {}),
        status: ApprovalStatus.PENDING,
        expiresAt: { gt: new Date() },
      },
    });

  it("holds an Ask call for approval while the agent is under the cap", async () => {
    const w = await newWorkspace("cap-under");
    const agentId = await w.newAgent();
    executorCalls = 0;

    const outcome = await forward(w, agentId);

    expect(outcome.status).toBe("approval_pending");
    if (outcome.status !== "approval_pending") return;
    const approval = await prisma.approval.findUniqueOrThrow({ where: { id: outcome.approvalId } });
    expect(approval).toMatchObject({
      tenantId: w.tenantId,
      agentId,
      status: "PENDING",
      toolCallId: outcome.toolCallId,
    });
    expect(executorCalls).toBe(0);
  });

  it("denies the next Ask call at the per-agent cap: no approval, nothing sent, recorded as a denial", async () => {
    const w = await newWorkspace("cap-agent");
    const agentId = await w.newAgent();
    await fill(w, agentId, 3);
    executorCalls = 0;

    const outcome = await forward(w, agentId);

    expect(outcome).toMatchObject({
      status: "denied",
      phase: "approval",
      reason: TOO_MANY_PENDING_APPROVALS.message,
      actionId: "gmail.forward",
    });
    // No fourth approval, and the executor was never asked for a client.
    expect(await pendingApprovals(w.tenantId, agentId)).toBe(3);
    expect(await prisma.approval.count({ where: { toolCallId: outcome.toolCallId } })).toBe(0);
    expect(executorCalls).toBe(0);

    const call = await prisma.toolCall.findUniqueOrThrow({ where: { id: outcome.toolCallId } });
    expect(call).toMatchObject({
      status: "DENIED",
      errorCode: "too_many_pending_approvals",
      errorMessage: TOO_MANY_PENDING_APPROVALS.message,
      response: null,
    });
    expect(call.completedAt).not.toBeNull();
    expect(call.meta).toMatchObject({ approvalCap: { limit: "agent", cap: 3, pending: 3 } });

    // The decision log has the request and the denial (with the rule's Ask), and no approval.
    const entries = await prisma.decisionLog.findMany({
      where: { tenantId: w.tenantId, payload: { path: ["toolCallId"], equals: outcome.toolCallId } },
      orderBy: { seq: "asc" },
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["call.requested", "policy.decided"]);
    expect(entries[1].payload).toMatchObject({
      phase: "request",
      effect: "deny",
      reason: "too_many_pending_approvals",
      policyEffect: "require_approval",
      approvalCap: { limit: "agent", cap: 3, pending: 3 },
    });
    expect(await verifyChain(w.tenantId)).toMatchObject({ ok: true });

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: w.tenantId, agentId, eventType: "connector.action.denied" },
    });
    expect(audit.errorCode).toBe("too_many_pending_approvals");

    // The agent is told why, and not to retry.
    const result = outcomeResult("gmail_forward", outcome, "http://localhost:5173/connections");
    expect(result.isError).toBe(true);
    // The text ends with the status as JSON, for clients that keep only an error's text.
    expect(result.content).toEqual([
      {
        type: "text",
        text: `gmail_forward did not run: ${TOO_MANY_PENDING_APPROVALS.message} Do not retry it or try another way around; tell the user.\ngatepoint_status: ${JSON.stringify(result.structuredContent)}`,
      },
    ]);
    expect(result.structuredContent).toMatchObject({ status: "denied", reason: TOO_MANY_PENDING_APPROVALS.message });
  });

  it("enforces the per-tenant cap across agents", async () => {
    const w = await newWorkspace("cap-tenant");
    const [a, b, c] = [await w.newAgent(), await w.newAgent(), await w.newAgent()];
    await fill(w, a, 3);
    await fill(w, b, 2);

    // c has nothing pending, but the tenant has 5.
    const outcome = await forward(w, c);

    expect(outcome).toMatchObject({ status: "denied", reason: TOO_MANY_PENDING_APPROVALS.message });
    const call = await prisma.toolCall.findUniqueOrThrow({ where: { id: outcome.toolCallId } });
    expect(call.meta).toMatchObject({ approvalCap: { limit: "tenant", cap: 5, pending: 5 } });
    expect(await pendingApprovals(w.tenantId)).toBe(5);
    expect(await pendingApprovals(w.tenantId, c)).toBe(0);
  });

  it("does not count expired or decided approvals", async () => {
    const w = await newWorkspace("cap-free");
    const agentId = await w.newAgent();
    await fill(w, agentId, 3);
    expect((await forward(w, agentId)).status).toBe("denied");

    const approvals = await prisma.approval.findMany({
      where: { tenantId: w.tenantId, agentId },
      orderBy: { createdAt: "asc" },
    });
    // Expired unanswered: still PENDING in the table, but no longer decidable.
    await prisma.approval.update({ where: { id: approvals[0].id }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await forward(w, agentId)).status).toBe("approval_pending");
    expect((await forward(w, agentId)).status).toBe("denied");

    // Decided either way.
    await prisma.approval.update({
      where: { id: approvals[1].id },
      data: { status: ApprovalStatus.DENIED, decidedAt: new Date() },
    });
    expect((await forward(w, agentId)).status).toBe("approval_pending");
    await prisma.approval.update({
      where: { id: approvals[2].id },
      data: { status: ApprovalStatus.APPROVED, decidedAt: new Date() },
    });
    expect((await forward(w, agentId)).status).toBe("approval_pending");
    expect((await forward(w, agentId)).status).toBe("denied");
    expect(await pendingApprovals(w.tenantId, agentId)).toBe(3);
  });

  it("lets exactly one of many parallel Ask calls at cap - 1 through, per agent", async () => {
    const w = await newWorkspace("cap-race-agent");
    const agentId = await w.newAgent();
    await fill(w, agentId, 2);
    await warmPool(8);

    const outcomes = await Promise.all(Array.from({ length: 8 }, (_, i) => forward(w, agentId, `x${i}@evil.test`)));

    expect(outcomes.filter((o) => o.status === "approval_pending")).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === "denied")).toHaveLength(7);
    expect(await pendingApprovals(w.tenantId, agentId)).toBe(3);
    expect(await verifyChain(w.tenantId)).toMatchObject({ ok: true });
  });

  it("lets exactly one of many parallel Ask calls at cap - 1 through, per tenant", async () => {
    const w = await newWorkspace("cap-race-tenant");
    const [a, b] = [await w.newAgent(), await w.newAgent()];
    await fill(w, a, 3);
    await fill(w, b, 1);
    const agents = await Promise.all(Array.from({ length: 6 }, () => w.newAgent()));
    await warmPool(6);

    const outcomes = await Promise.all(agents.map((agentId) => forward(w, agentId)));

    expect(outcomes.filter((o) => o.status === "approval_pending")).toHaveLength(1);
    expect(await pendingApprovals(w.tenantId)).toBe(5);
  });

  it("counts only the caller's tenant", async () => {
    const full = await newWorkspace("cap-iso-full");
    const empty = await newWorkspace("cap-iso-empty");
    const fullAgent = await full.newAgent();
    await fill(full, fullAgent, 3);
    await fill(full, await full.newAgent(), 2);
    expect((await forward(full, await full.newAgent())).status).toBe("denied");

    // The other tenant is unaffected, up to its own caps.
    const agentId = await empty.newAgent();
    await fill(empty, agentId, 3);
    expect((await forward(empty, agentId)).status).toBe("denied");
    expect(await pendingApprovals(empty.tenantId)).toBe(3);
    expect(await pendingApprovals(full.tenantId)).toBe(5);
  });

  it("never lets self-imposed asks use up the tenant's cap, but keeps them within the agent's", async () => {
    const w = await newWorkspace("cap-self");
    // Five pending asks across two agents, all of them the member's own ("confirm before it runs").
    const first = await w.newAgent();
    const second = await w.newAgent();
    await fill(w, first, 3);
    await fill(w, second, 2);
    await prisma.approval.updateMany({ where: { tenantId: w.tenantId }, data: { imposedBy: "SELF" } });

    // At the tenant cap (5) were they admin-imposed; self-imposed ones leave room for another agent.
    expect((await forward(w, await w.newAgent())).status).toBe("approval_pending");

    // The agent that already has three of its own still meets the per-agent cap (negative case).
    const capped = await forward(w, first);
    expect(capped).toMatchObject({ status: "denied", code: TOO_MANY_PENDING_APPROVALS.code });
  });
});
