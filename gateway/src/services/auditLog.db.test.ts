import { randomBytes } from "crypto";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { useTestDatabase } from "../test/db";

const databaseUrl = useTestDatabase();

const { AUDIT_EVENTS, logAuditEvent } = await import("./auditLog");

describe.skipIf(!databaseUrl)("logAuditEvent (real database)", () => {
  let prisma: PrismaClient;
  const tenantId = `audit-${randomBytes(6).toString("hex")}`;

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.auditLog.deleteMany({ where: { tenantId } });
    await prisma.$disconnect();
  });

  it("writes a row for an event without metadata", async () => {
    await logAuditEvent(AUDIT_EVENTS.AGENT_CREATE_SUCCESS, { tenantId, agentId: "agent-a", success: true }, {});

    const rows = await prisma.auditLog.findMany({ where: { tenantId } });
    expect(rows.map((row) => [row.eventType, row.metadata])).toEqual([["agent.create.success", null]]);
  });

  it("writes metadata without its sensitive fields", async () => {
    await logAuditEvent(
      AUDIT_EVENTS.AGENT_DELETE_SUCCESS,
      { tenantId, agentId: "agent-b", success: true, metadata: { reason: "cleanup", apiToken: "x" } },
      {},
    );

    const row = await prisma.auditLog.findFirst({ where: { tenantId, agentId: "agent-b" } });
    expect(row?.metadata).toEqual({ reason: "cleanup" });
  });
});
