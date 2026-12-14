// The approvals inbox (GET /v1/dashboard/approvals and /approvals/:approvalId) against a real Postgres:
// pending and decided lists with a server-built summary, the Details view, and deciding through the
// tool-call routes.
//
// Negative cases: tenant B can neither list, open nor decide tenant A's approvals; a VIEWER sees
// can_decide false and gets 403 when deciding (the call stays pending); an expired approval is listed
// as expired and approving it answers 409 approval_expired; email bodies and notes never appear in the
// list or Details responses.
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
    { keepApprovalCopy = true }: { keepApprovalCopy?: boolean } = {},
  ) {
    const argsHash = hashArgs(args);
    const call = await prisma.toolCall.create({
      data: {
        tenantId: t.tenantId,
        agentId: t.agentId,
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
        agentId: t.agentId,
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
});
