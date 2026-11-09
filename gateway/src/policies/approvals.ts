// Creates the pending Approval row for a call that a policy sent to require_approval.
import { Prisma, ApprovalKind, ApprovalStatus } from "@prisma/client";

import { prisma } from "../prisma";

export async function createApprovalRecord(options: {
  tenantId: string;
  agentId: string;
  toolCallId: string;
  toolId: string;
  kind: ApprovalKind;
  args?: Prisma.InputJsonValue;
  result?: Prisma.InputJsonValue;
  reason?: string | null;
}): Promise<void> {
  await prisma.approval.create({
    data: {
      tenantId: options.tenantId,
      agentId: options.agentId,
      toolCallId: options.toolCallId,
      toolId: options.toolId,
      kind: options.kind,
      status: ApprovalStatus.PENDING,
      argsRedacted: options.args ?? Prisma.DbNull,
      resultRedacted: options.result ?? Prisma.DbNull,
      reason: options.reason ?? null,
    },
  });
}
