// What to tell someone the gateway sent back from "Sign in with Google" with ?google_error=<code>
// (gateway/src/portal/googleSignIn.ts GoogleSignInErrorCode). Unknown codes get the generic line.

const MESSAGES: Record<string, string> = {
  access_denied: 'Google sign-in was cancelled.',
  invalid_state: 'That Google sign-in expired or was already used. Try again.',
  state_expired: 'That Google sign-in took too long. Try again.',
  email_not_verified: "Google hasn't verified this account's email address, so it can't be used to sign in here.",
  account_conflict:
    'A Gatepoint account with this email already exists, so Google sign-in is not available for it. Sign in with your email and password instead.',
  no_membership: 'This account is not a member of any workspace.',
  signup_not_allowed: 'This Gatepoint only accepts invited emails.',
  invitation_required:
    "Google can't confirm this address is still yours (it isn't managed by its domain's Google Workspace). Sign up with the invitation link you were sent.",
  server_error: 'Something went wrong on our side while signing you in with Google. Try again.',
};

const GENERIC = "We couldn't sign you in with Google. Try again.";

/** The message for a ?google_error code, or undefined when there is none. */
export function googleSignInErrorMessage(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  return Object.prototype.hasOwnProperty.call(MESSAGES, code) ? MESSAGES[code] : GENERIC;
}
