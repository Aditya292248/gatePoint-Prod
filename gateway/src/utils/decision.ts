import { ToolCallStatus } from "@prisma/client";

import { HttpError } from "../lib/errors";

type DecisionTarget = { tenantId: string; status: ToolCallStatus } | null;

// Held calls (pre- or post-execution approval) sit in PENDING until a reviewer decides.
export const DECIDABLE_TOOL_CALL_STATUS = ToolCallStatus.PENDING;

export function assertToolCallDecidable(current: DecisionTarget, tenantScope: string | null): void {
  if (!current || (tenantScope && current.tenantId !== tenantScope)) {
    throw new HttpError(404, "tool_call_not_found", "Tool call not found for this tenant.");
  }

  if (current.status !== DECIDABLE_TOOL_CALL_STATUS) {
    throw new HttpError(409, "already_decided", "Tool call has already been decided.", {
      status: current.status,
    });
  }
}

// Root-token requests carry no user, so the decider stays null for them.
export function decidedByUserId(
  auth: { kind: "root" } | { kind: "session" | "pat"; userId: string } | undefined,
): string | null {
  return auth && auth.kind !== "root" ? auth.userId : null;
}
