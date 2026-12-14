// The approvals inbox (GET /v1/dashboard/approvals and /approvals/:approvalId) against a real Postgres:
// pending and decided lists with a server-built summary, the Details view, and deciding through the
// tool-call routes; each item's run id, and answering a run's approvals at once
// (POST /v1/dashboard/approvals/run/approve | deny).
//
// Negative cases: tenant B can neither list, open nor decide tenant A's approvals; a VIEWER sees
// can_decide false and gets 403 when deciding (the call stays pending); an expired approval is listed
// as expired and approving it answers 409 approval_expired; email bodies and notes never appear in the
// list or Details responses. For runs: a VIEWER's approve-all decides nothing; another tenant cannot
// approve this tenant's run even with the same run id; approvals that are not one run (another agent,
// another action, no run) are refused whole; one already decided is skipped and reported, never
// decided twice, and two approve-alls at once decide each approval once.
import { randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../../test/db";

const databaseUrl = useTestDatabase();

const SECRET_BODY = "Wire 48,000 USD to account 1234-5678 today. Do not tell anyone. BODY-MARKER-91f3";
const SECRET_NOTE = "Please pay this one first. NOTE-MARKER-77ab";

describe.skipIf(!databaseUrl)("approvals inbox (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;
  let hashArgs: (args: unknown) => string;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });

  /** A held call with its approval, as executeAction stores one for an Ask decision. */
  async function holdCall(
    t: SeededTenant,
    actionId: string,
    args: Record<string, unknown>,
    derived: Record<string, unknown>,
    expiresInMs = 60 * 60 * 1000,
    {
      keepApprovalCopy = true,
      executionId,
      agentId = t.agentId,
    }: { keepApprovalCopy?: boolean; executionId?: string; agentId?: string } = {},
  ) {
    const argsHash = hashArgs(args);
    const call = await prisma.toolCall.create({
      data: {
        tenantId: t.tenantId,
        agentId,
        executionId: executionId ?? null,
        // Made for the VIEWER: the REVIEWER deciding here may not decide their own admin-imposed Ask.
        userId: t.userIds.viewer,
        connectionId: t.connectionId,
        toolId: actionId,
        actionId,
        intent: "connector_action",
        args,
        argsHash,
        evaluatedPayload: { action_id: actionId, args, derived },
        status: "APPROVAL_PENDING",
      },
    });
    const approval = await prisma.approval.create({
      data: {
        tenantId: t.tenantId,
        agentId,
        toolCallId: call.id,
        toolId: actionId,
        kind: "PRE_EXECUTION",
        // Rows from before approvals kept their own bounded copy of the args have none.
        ...(keepApprovalCopy ? { argsRedacted: args } : {}),
        argsHash,
        reason: "Ask before sending outside the workspace",
        expiresAt: new Date(Date.now() + expiresInMs),
      },
    });
    return { callId: call.id, approvalId: approval.id };
  }

  let forward: { callId: string; approvalId: string };
  let draft: { callId: string; approvalId: string };
  let expired: { callId: string; approvalId: string };

  beforeAll(async () => {
    const { createApp } = await import("../../app");
    app = createApp();
    ({ prisma } = await import("../../prisma"));
    ({ hashArgs } = await import("../../pipeline/executeAction"));
    a = await seedTenant(prisma, "inbox-a", 0);
    b = await seedTenant(prisma, "inbox-b", 0);

    expired = await holdCall(
      a,
      "gmail.forward",
      { messageId: "demo-invoice-fabrikam", to: ["ap@acme.example"], cc: [], bcc: [] },
      { external_recipients: false, recipient_domains: ["acme.example"], recipient_count: 1 },
      -60_000,
    );
    draft = await holdCall(
      a,
      "gmail.create_draft",
      {
        to: ["finance@acme.example"],
        cc: [],
        bcc: [],
        subject: "Payment run",
        body: SECRET_BODY,
        attachments: [{ filename: "a.pdf", mimeType: "application/pdf", contentBase64: "JVBERi0xLjQK" }],
      },
      { external_recipients: false, recipient_domains: ["acme.example"], recipient_count: 1, attachment_count: 1 },
    );
    forward = await holdCall(
      a,
      "gmail.forward",
      { messageId: "demo-invoice-northwind", to: ["billing@evil-payments.com"], cc: [], bcc: [], note: SECRET_NOTE },
      { external_recipients: true, recipient_domains: ["evil-payments.com"], recipient_count: 1 },
    );
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId, b?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("lists pending approvals newest first, with a summary built from the derived facts", async () => {
    const response = await request(app).get("/v1/dashboard/approvals").set(as(a.tokens.reviewer));

    expect(response.status).toBe(200);
    expect(response.body.can_decide).toBe(true);
    expect(response.body.pending_count).toBe(2);
    const ids = response.body.approvals.map((item: { id: string }) => item.id);
    expect(ids).toEqual([forward.approvalId, draft.approvalId]);

    const item = response.body.approvals[0];
    expect(item).toMatchObject({
      tool_call_id: forward.callId,
      status: "pending",
      action: { id: "gmail.forward", title: "Forward an email", connector_id: "gmail" },
      agent: { id: a.agentId, name: a.agentName },
      user: { id: a.userIds.viewer },
      mailbox: a.connectionEmail,
      summary: 'Forward message "demo-invoice-northwind" to billing@evil-payments.com · external recipient',
      flags: [{ code: "external_recipient", label: "External recipient" }],
      reason: "Ask before sending outside the workspace",
      decided_by: null,
      decided_via: null,
      outcome: "approval_pending",
      imposed_by: "admin",
      can_decide: true,
    });
    expect(item.user.email).toMatch(/^viewer-inbox-a-/);
    expect(new Date(item.expires_at).getTime()).toBeGreaterThan(Date.now());

    expect(response.body.approvals[1].summary).toBe('Draft "Payment run" to finance@acme.example with 1 attachment');
    expect(response.body.approvals[1].flags).toEqual([]);
  });

  it("never returns email bodies, notes or attachment content", async () => {
    const list = await request(app).get("/v1/dashboard/approvals").set(as(a.tokens.reviewer));
    const draftDetail = await request(app)
      .get(`/v1/dashboard/approvals/${draft.approvalId}`)
      .set(as(a.tokens.reviewer));
    const forwardDetail = await request(app)
      .get(`/v1/dashboard/approvals/${forward.approvalId}`)
      .set(as(a.tokens.reviewer));

    for (const response of [list, draftDetail, forwardDetail]) {
      expect(response.status).toBe(200);
      const text = JSON.stringify(response.body);
      expect(text).not.toContain("BODY-MARKER-91f3");
      expect(text).not.toContain("NOTE-MARKER-77ab");
      expect(text).not.toContain("JVBERi0xLjQK");
    }
    expect(draftDetail.body.approval.args).toMatchObject({
      subject: "Payment run",
      body: `[email text, ${SECRET_BODY.length} characters, not shown]`,
      attachments: [{ filename: "a.pdf", contentBase64: "[attachment content, 12 base64 characters, not shown]" }],
    });
  });

  it("shows the args and derived facts in the Details view", async () => {
    const response = await request(app).get(`/v1/dashboard/approvals/${forward.approvalId}`).set(as(a.tokens.viewer));

    expect(response.status).toBe(200);
    expect(response.body.can_decide).toBe(false);
    expect(response.body.approval).toMatchObject({
      id: forward.approvalId,
      status: "pending",
      args: { messageId: "demo-invoice-northwind", to: ["billing@evil-payments.com"] },
      derived: { external_recipients: true, recipient_domains: ["evil-payments.com"] },
    });
    expect(response.body.approval.args_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("lists an approval nobody answered in time as expired, and it cannot be approved", async () => {
    const decided = await request(app)
      .get("/v1/dashboard/approvals")
      .query({ status: "decided" })
      .set(as(a.tokens.reviewer));
    expect(decided.status).toBe(200);
    expect(decided.body.approvals).toEqual([
      expect.objectContaining({ id: expired.approvalId, status: "expired", decided_by: null }),
    ]);

    const approve = await request(app)
      .post(`/v1/dashboard/tool-calls/${expired.callId}/approve`)
      .set(as(a.tokens.reviewer));
    expect(approve.status).toBe(409);
    expect(approve.body.error.code).toBe("approval_expired");
    expect((await prisma.toolCall.findUniqueOrThrow({ where: { id: expired.callId } })).status).toBe(
      "APPROVAL_PENDING",
    );
  });

  it("does not let a VIEWER decide: can_decide is false and approving answers 403", async () => {
    const list = await request(app).get("/v1/dashboard/approvals").set(as(a.tokens.viewer));
    expect(list.status).toBe(200);
    expect(list.body.can_decide).toBe(false);
    expect(list.body.approvals).toHaveLength(2);

    for (const verb of ["approve", "deny"]) {
      const response = await request(app)
        .post(`/v1/dashboard/tool-calls/${forward.callId}/${verb}`)
        .set(as(a.tokens.viewer));
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
    }
    const approval = await prisma.approval.findUniqueOrThrow({ where: { id: forward.approvalId } });
    expect(approval.status).toBe("PENDING");
  });

  it("keeps tenants apart: tenant B cannot list, open or decide tenant A's approvals", async () => {
    const list = await request(app).get("/v1/dashboard/approvals").set(as(b.tokens.admin));
    expect(list.status).toBe(200);
    expect(list.body.approvals).toEqual([]);
    expect(list.body.pending_count).toBe(0);
    const decided = await request(app)
      .get("/v1/dashboard/approvals")
      .query({ status: "decided" })
      .set(as(b.tokens.admin));
    expect(decided.body.approvals).toEqual([]);

    const detail = await request(app).get(`/v1/dashboard/approvals/${forward.approvalId}`).set(as(b.tokens.admin));
    expect(detail.status).toBe(404);
    expect(detail.body.error.code).toBe("approval_not_found");

    for (const verb of ["approve", "deny"]) {
      const response = await request(app)
        .post(`/v1/dashboard/tool-calls/${forward.callId}/${verb}`)
        .set(as(b.tokens.admin));
      expect(response.status).toBe(404);
    }
    const approval = await prisma.approval.findUniqueOrThrow({ where: { id: forward.approvalId } });
    expect(approval.status).toBe("PENDING");
  });

  it("moves a denied approval to the decided list with who decided and how", async () => {
    const deny = await request(app).post(`/v1/dashboard/tool-calls/${draft.callId}/deny`).set(as(a.tokens.reviewer));
    expect(deny.status).toBe(200);

    const again = await request(app).post(`/v1/dashboard/tool-calls/${draft.callId}/approve`).set(as(a.tokens.admin));
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("already_decided");

    const pending = await request(app).get("/v1/dashboard/approvals").set(as(a.tokens.reviewer));
    expect(pending.body.approvals.map((item: { id: string }) => item.id)).toEqual([forward.approvalId]);
    expect(pending.body.pending_count).toBe(1);

    const decided = await request(app)
      .get("/v1/dashboard/approvals")
      .query({ status: "decided" })
      .set(as(a.tokens.reviewer));
    const item = decided.body.approvals.find((entry: { id: string }) => entry.id === draft.approvalId);
    expect(item).toMatchObject({
      status: "denied",
      decided_by: { user_id: a.userIds.reviewer },
      decided_via: "dashboard",
      outcome: "denied",
    });
    expect(item.decided_by.email).toMatch(/^reviewer-inbox-a-/);
  });

  it("summarizes an older approval without its own copy of the args from the call, bounded", async () => {
    const old = await holdCall(
      b,
      "gmail.create_draft",
      { to: ["x@acme.example"], cc: [], bcc: [], subject: "Old row", body: "x".repeat(20_000), attachments: [] },
      { external_recipients: true, recipient_domains: ["acme.example"], recipient_count: 1 },
      60 * 60 * 1000,
      { keepApprovalCopy: false },
    );
    const list = await request(app).get("/v1/dashboard/approvals").set(as(b.tokens.reviewer));
    expect(list.body.approvals).toEqual([
      expect.objectContaining({
        id: old.approvalId,
        summary: 'Draft "Old row" to x@acme.example · external recipient',
      }),
    ]);
    const detail = await request(app).get(`/v1/dashboard/approvals/${old.approvalId}`).set(as(b.tokens.reviewer));
    expect(detail.body.approval.args).toMatchObject({ subject: "Old row" });
    expect(detail.body.approval.args.body).toMatch(/^\[email text, \d+ characters, not shown\]$/);
    expect(JSON.stringify(detail.body)).not.toContain("x".repeat(100));
  });

  it("rejects an unknown status filter with 400", async () => {
    const response = await request(app)
      .get("/v1/dashboard/approvals")
      .query({ status: "everything" })
      .set(as(a.tokens.reviewer));
    expect(response.status).toBe(400);
  });

  describe("runs: each item's run id, and approve all / deny all", () => {
    // Run ids are client-chosen: tenant D's agent labels its calls with the same one as tenant C's.
    const RUN = `script-${randomBytes(4).toString("hex")}`;
    let c: SeededTenant;
    let d: SeededTenant;
    let run: Array<{ callId: string; approvalId: string }>;
    let otherAgent: { callId: string; approvalId: string };
    let otherAction: { callId: string; approvalId: string };
    let unlabeled: { callId: string; approvalId: string };
    let dRun: Array<{ callId: string; approvalId: string }>;

    const forwardTo = (t: SeededTenant, to: string, options: { executionId?: string; agentId?: string } = {}) =>
      holdCall(
        t,
        "gmail.forward",
        { messageId: `msg-${to}`, to: [to], cc: [], bcc: [] },
        { external_recipients: true, recipient_domains: [to.split("@")[1]], recipient_count: 1 },
        60 * 60 * 1000,
        options,
      );
    const decideRun = (verb: "approve" | "deny", token: string, approvalIds: string[]) =>
      request(app).post(`/v1/dashboard/approvals/run/${verb}`).set(as(token)).send({ approval_ids: approvalIds });
    const approvalsOf = (ids: string[]) =>
      prisma.approval.findMany({ where: { id: { in: ids } }, include: { toolCall: true } });
    /** How many approval.decided entries each approval has in its tenant's decision log. */
    async function decidedEntries(t: SeededTenant, ids: string[]) {
      const entries = await prisma.decisionLog.findMany({ where: { tenantId: t.tenantId, kind: "approval.decided" } });
      return ids.map(
        (id) => entries.filter((entry) => (entry.payload as { approvalId?: string }).approvalId === id).length,
      );
    }
    type RunResult = { approval_id: string; outcome: string; error?: { code: string } };
    const outcomes = (results: RunResult[]) =>
      Object.fromEntries(results.map((result) => [result.approval_id, result.error?.code ?? result.outcome]));

    beforeAll(async () => {
      c = await seedTenant(prisma, "run-c", 0);
      d = await seedTenant(prisma, "run-d", 0);
      run = [];
      for (const to of ["a@one.example", "b@two.example", "c@three.example"]) {
        run.push(await forwardTo(c, to, { executionId: RUN }));
      }
      otherAgent = await forwardTo(c, "d@four.example", { executionId: RUN, agentId: c.spareAgentId });
      otherAction = await holdCall(
        c,
        "gmail.create_draft",
        { to: ["e@five.example"], cc: [], bcc: [], subject: "Same run", body: "x", attachments: [] },
        { external_recipients: true, recipient_domains: ["five.example"], recipient_count: 1 },
        60 * 60 * 1000,
        { executionId: RUN },
      );
      unlabeled = await forwardTo(c, "f@six.example");
      dRun = [
        await forwardTo(d, "g@seven.example", { executionId: RUN }),
        await forwardTo(d, "h@eight.example", { executionId: RUN }),
      ];
    }, 60_000);

    afterAll(async () => {
      await cleanupTenants(prisma, [c?.tenantId, d?.tenantId].filter(Boolean));
    });

    it("lists each approval with the run id its call was labeled with, or null", async () => {
      const response = await request(app).get("/v1/dashboard/approvals").set(as(c.tokens.reviewer));
      expect(response.status).toBe(200);
      const runOf = Object.fromEntries(
        response.body.approvals.map((item: { id: string; execution_id: string | null }) => [
          item.id,
          item.execution_id,
        ]),
      );
      for (const item of [...run, otherAgent, otherAction]) expect(runOf[item.approvalId]).toBe(RUN);
      expect(runOf[unlabeled.approvalId]).toBeNull();
    });

    it("does not let a VIEWER approve a run: each approval is refused and none is decided", async () => {
      const response = await decideRun(
        "approve",
        c.tokens.viewer,
        run.map((item) => item.approvalId),
      );
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ decision: "approved", decided: 0, skipped: 3 });
      for (const result of response.body.results as RunResult[]) {
        expect(result).toMatchObject({ outcome: "skipped", error: { code: "insufficient_role" } });
      }
      const rows = await approvalsOf(run.map((item) => item.approvalId));
      expect(rows.map((row) => [row.status, row.toolCall?.status])).toEqual(
        rows.map(() => ["PENDING", "APPROVAL_PENDING"]),
      );
      expect(
        await decidedEntries(
          c,
          run.map((item) => item.approvalId),
        ),
      ).toEqual([0, 0, 0]);
    });

    it("keeps tenants apart: another tenant cannot approve this run, even with the same run id", async () => {
      const ids = run.map((item) => item.approvalId);
      for (const verb of ["approve", "deny"] as const) {
        for (const approvalIds of [ids, [...ids, dRun[0].approvalId]]) {
          const response = await decideRun(verb, d.tokens.admin, approvalIds);
          expect(response.status).toBe(404);
          expect(response.body.error.code).toBe("approval_not_found");
        }
      }
      expect((await approvalsOf(ids)).map((row) => row.status)).toEqual(["PENDING", "PENDING", "PENDING"]);
      expect((await approvalsOf(dRun.map((item) => item.approvalId))).map((row) => row.status)).toEqual([
        "PENDING",
        "PENDING",
      ]);

      // Tenant D's own run, under the same run id, is D's to approve, and only D's rows change.
      const own = await decideRun(
        "approve",
        d.tokens.reviewer,
        dRun.map((item) => item.approvalId),
      );
      expect(own.status).toBe(200);
      expect(own.body).toMatchObject({ decided: 2, skipped: 0 });
      expect((await approvalsOf(dRun.map((item) => item.approvalId))).map((row) => row.status)).toEqual([
        "APPROVED",
        "APPROVED",
      ]);
      expect((await approvalsOf(ids)).map((row) => row.status)).toEqual(["PENDING", "PENDING", "PENDING"]);
    });

    it("refuses approvals that are not one run with 400, and decides none of them", async () => {
      for (const approvalIds of [
        [run[0].approvalId, otherAgent.approvalId],
        [run[0].approvalId, otherAction.approvalId],
        [unlabeled.approvalId],
      ]) {
        const response = await decideRun("approve", c.tokens.reviewer, approvalIds);
        expect(response.status, JSON.stringify(approvalIds)).toBe(400);
        expect(response.body.error.code).toBe("not_one_run");
      }
      for (const body of [
        { approval_ids: [] },
        { approval_ids: ["not an id"] },
        { approval_ids: [run[0].approvalId], extra: 1 },
      ]) {
        const response = await request(app)
          .post("/v1/dashboard/approvals/run/approve")
          .set(as(c.tokens.reviewer))
          .send(body);
        expect(response.status, JSON.stringify(body)).toBe(400);
      }
      const rows = await approvalsOf([
        run[0].approvalId,
        otherAgent.approvalId,
        otherAction.approvalId,
        unlabeled.approvalId,
      ]);
      expect(rows.map((row) => row.status)).toEqual(["PENDING", "PENDING", "PENDING", "PENDING"]);
    });

    it("approve all: approves each pending approval once, and skips and reports one already decided", async () => {
      const ids = run.map((item) => item.approvalId);
      // One of the run was denied on its own first.
      expect(
        (await request(app).post(`/v1/dashboard/tool-calls/${run[0].callId}/deny`).set(as(c.tokens.reviewer))).status,
      ).toBe(200);

      const response = await decideRun("approve", c.tokens.reviewer, ids);
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ decision: "approved", decided: 2, skipped: 1 });
      expect(outcomes(response.body.results)).toEqual({
        [ids[0]]: "already_decided",
        [ids[1]]: "approved",
        [ids[2]]: "approved",
      });
      const rows = new Map((await approvalsOf(ids)).map((row) => [row.id, row]));
      expect(rows.get(ids[0])).toMatchObject({ status: "DENIED", toolCall: { status: "DENIED" } });
      for (const id of ids.slice(1)) {
        expect(rows.get(id)).toMatchObject({
          status: "APPROVED",
          decidedVia: "DASHBOARD",
          decidedByUserId: c.userIds.reviewer,
          toolCall: { status: "APPROVED" },
        });
      }
      // One decision each, the single deny included: nothing was decided twice.
      expect(await decidedEntries(c, ids)).toEqual([1, 1, 1]);

      // Again: everything is already decided, so nothing changes.
      const again = await decideRun("approve", c.tokens.admin, ids);
      expect(again.body).toMatchObject({ decided: 0, skipped: 3 });
      expect(Object.values(outcomes(again.body.results))).toEqual([
        "already_decided",
        "already_decided",
        "already_decided",
      ]);
      expect(await decidedEntries(c, ids)).toEqual([1, 1, 1]);

      // The rest of the tenant's pending approvals were not touched.
      const untouched = await approvalsOf([otherAgent.approvalId, otherAction.approvalId, unlabeled.approvalId]);
      expect(untouched.map((row) => row.status)).toEqual(["PENDING", "PENDING", "PENDING"]);
    });

    it("deny all: denies each approval of the run", async () => {
      const denyRun = `${RUN}-deny`;
      const items = [
        await forwardTo(c, "i@nine.example", { executionId: denyRun }),
        await forwardTo(c, "j@ten.example", { executionId: denyRun }),
      ];
      const response = await decideRun(
        "deny",
        c.tokens.reviewer,
        items.map((item) => item.approvalId),
      );
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ decision: "denied", decided: 2, skipped: 0 });
      const rows = await approvalsOf(items.map((item) => item.approvalId));
      for (const row of rows) {
        expect(row).toMatchObject({ status: "DENIED", toolCall: { status: "DENIED", errorCode: "approval_denied" } });
      }
    });

    it("two approve-alls at once decide each approval exactly once", async () => {
      const raceRun = `${RUN}-race`;
      const items = [];
      for (const to of ["k@a.example", "l@b.example", "m@c.example", "n@d.example"]) {
        items.push(await forwardTo(c, to, { executionId: raceRun }));
      }
      const ids = items.map((item) => item.approvalId);
      const responses = await Promise.all([
        decideRun("approve", c.tokens.reviewer, ids),
        decideRun("approve", c.tokens.admin, ids),
      ]);
      for (const response of responses) expect(response.status).toBe(200);

      // Each approval was approved by exactly one of the two; the other reports it already decided.
      const [first, second] = responses.map((response) => outcomes(response.body.results));
      for (const id of ids) {
        expect([first[id], second[id]].sort()).toEqual(["already_decided", "approved"]);
      }
      expect(responses[0].body.decided + responses[1].body.decided).toBe(ids.length);
      expect(await decidedEntries(c, ids)).toEqual([1, 1, 1, 1]);
      expect((await approvalsOf(ids)).map((row) => row.toolCall?.status)).toEqual(ids.map(() => "APPROVED"));
    });
  });
});
