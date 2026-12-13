// Enforces SIGNUP_ALLOWED_EMAILS (utils/signupAllowList.ts) wherever a new account and workspace
// can be created: POST /v1/portal/signup and Sign in with Google's new-user path (the MCP consent
// screen signs people up and in through those same two). createPortalAccount checks it again, so
// a future caller cannot skip it.
//
// Only creating an account is gated. An account that exists keeps signing in after its address
// is taken off the list; removing someone is a separate admin action. The root-admin
// POST /v1/tenants route creates a tenant with no user and is not gated: it is operator-only.
//
// With DEMO_MODE=true (the hosted demo) public sign-up is closed whatever the list says: the only
// way in is an invitation, which provisions its workspace itself (src/demo), not through here.
import { getConfig } from "../config";
import { HttpError } from "../lib/errors";
import { AUDIT_EVENTS, SYSTEM_AUDIT_TENANT, logAuditEvent, type AuditLogContext } from "../services/auditLog";
import { isEmailAllowedBy } from "../utils/signupAllowList";

export const SIGNUP_NOT_ALLOWED = "signup_not_allowed";
export const SIGNUP_NOT_ALLOWED_MESSAGE = "This Gatepoint only accepts invited emails.";
export const DEMO_SIGNUP_CLOSED_MESSAGE =
  "This Gatepoint is an invitation-only demo: open the invitation link the presenter sent you.";

export type SignupMethod = "password" | "google";

/** Whether `email` may create a new account on this gateway. */
export function isSignupAllowed(email: string): boolean {
  const config = getConfig();
  if (config.demo.enabled) return false;
  return isEmailAllowedBy(config.signupAllowList, email);
}

/** The refusal createPortalAccount throws when called for an address that is not allowed. */
export class SignupNotAllowedError extends HttpError {
  constructor() {
    super(403, SIGNUP_NOT_ALLOWED, getConfig().demo.enabled ? DEMO_SIGNUP_CLOSED_MESSAGE : SIGNUP_NOT_ALLOWED_MESSAGE);
    this.name = "SignupNotAllowedError";
  }
}

/**
 * Records a refused sign-up in the ops audit log (not the decision chain). There is no tenant
 * yet, so it goes under "system", like the root-token events. `errorCode` is the refusal the
 * visitor got: signup_not_allowed, or invitation_required / invitation_invalid for a listed
 * address that did not prove it owns it (portal/signupInvitations.ts).
 */
export async function auditRefusedSignup(
  email: string,
  method: SignupMethod,
  context: AuditLogContext,
  errorCode: string = SIGNUP_NOT_ALLOWED,
): Promise<void> {
  await logAuditEvent(
    AUDIT_EVENTS.SIGNUP_REFUSED,
    {
      tenantId: SYSTEM_AUDIT_TENANT,
      success: false,
      errorCode,
      metadata: { email, method },
    },
    context,
  );
}
