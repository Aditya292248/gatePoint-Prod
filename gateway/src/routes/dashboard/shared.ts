// Helpers shared by the dashboard routes that change permissions (rules.ts, people.ts, policies.ts,
// members.ts) or read logs (logs.ts, audit.ts).
import type { AnyActionDefinition } from "@gatepoint/connectors";
import { z } from "zod";

import { HttpError } from "../../lib/errors";
import type { TenantContext } from "../../middleware/requireTenantRole";
import { connectorRegistry } from "../../pipeline/connectors";
import { isConcurrentPolicyWrite } from "../../utils/policyUpdate";

export const idSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/, "Expected an id");

/** The caller's user id; 403 for the root token, which has none to record the change under. */
export function signedInUser(tenant: TenantContext, doing: string): string {
  if (!tenant.actor.userId) {
    throw new HttpError(403, "forbidden", `${doing} needs a signed-in user.`);
  }
  return tenant.actor.userId;
}

export function actionOr404(actionId: string): AnyActionDefinition {
  const action = connectorRegistry.findAction(actionId);
  if (!action) throw new HttpError(404, "unknown_action", `There is no action called ${actionId}.`);
  return action;
}

/** A `.catch` for a policy write: a concurrent write of the same policy is a 409 the caller can retry. */
export function conflictOnConcurrentWrite(message: string) {
  return (error: unknown): never => {
    if (isConcurrentPolicyWrite(error)) throw new HttpError(409, "conflict", message);
    throw error;
  };
}
