import { MembershipRole } from "@prisma/client";

import { HttpError } from "../lib/errors";

type AuthContext =
  | { kind: "root" }
  | { kind: "session" | "pat"; role: MembershipRole };

const APPROVAL_DECIDER_ROLES: readonly MembershipRole[] = [MembershipRole.ADMIN, MembershipRole.REVIEWER];

export function assertCanDecideApprovals(auth: AuthContext | undefined): void {
  if (auth?.kind === "root") {
    return;
  }

  if ((auth?.kind === "session" || auth?.kind === "pat") && APPROVAL_DECIDER_ROLES.includes(auth.role)) {
    return;
  }

  throw new HttpError(403, "insufficient_role", "Only reviewers or administrators can approve or deny tool calls.");
}

export function assertCanEditPolicies(auth: AuthContext | undefined): void {
  if ((auth?.kind === "session" || auth?.kind === "pat") && auth.role === MembershipRole.ADMIN) {
    return;
  }

  throw new HttpError(403, "insufficient_role", "Only administrators can edit policies.");
}
