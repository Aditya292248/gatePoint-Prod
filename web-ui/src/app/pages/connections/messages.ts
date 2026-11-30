// Plain words for what the Connections page shows: Gmail scopes, why a connection stopped working,
// and what to do after a failed "Connect Gmail" (the gateway's callback returns
// ?error=<code>&connector=gmail).

const SCOPE_WORDS: Record<string, string> = {
  'gmail.readonly': 'Read your email',
  'gmail.compose': 'Write drafts',
  'gmail.send': 'Send email',
  'gmail.modify': 'Read, label and archive email',
  'gmail.labels': 'Manage labels',
  'gmail.metadata': 'See who emails you and their subjects',
};

// Sign-in scopes that only say which Google account this is.
const IDENTITY_SCOPES = new Set(['openid', 'email', 'profile', 'userinfo.email', 'userinfo.profile']);

/** "https://www.googleapis.com/auth/gmail.send" -> "Send email". Identity-only scopes are left out. */
export function scopesInWords(scopes: string[]): string[] {
  const words: string[] = [];
  for (const scope of scopes) {
    const name = scope.split('/').pop() ?? scope;
    if (IDENTITY_SCOPES.has(name)) continue;
    const text = SCOPE_WORDS[name] ?? `Google permission: ${name}`;
    if (!words.includes(text)) words.push(text);
  }
  return words;
}

const CONNECT_ERRORS: Record<string, string> = {
  access_denied:
    "You chose not to allow access on Google, so nothing was connected. You can try again whenever you're ready.",
  scope_not_granted:
    'Google connected, but the Gmail permissions were unticked. Gatepoint needs at least one of them. Try again and leave the Gmail boxes ticked.',
  no_refresh_token:
    "Google didn't give Gatepoint lasting access. Remove Gatepoint at myaccount.google.com/permissions, then connect again.",
  invalid_state: 'That sign-in was opened twice or came from another window. Start again with Connect Gmail.',
  state_expired: 'That sign-in took too long. Start again with Connect Gmail.',
  google_error: 'Google reported a problem. Try again in a minute.',
  token_exchange_failed: "Google didn't accept the sign-in. Try again.",
  invalid_id_token: "Gatepoint couldn't confirm which Google account this is. Try again.",
};

export const CONNECT_ERROR_FALLBACK = "Gmail couldn't be connected. Try again.";

// The code comes from the address bar, so only own keys count ("constructor" is not a code).
export const connectErrorMessage = (code: string): string =>
  Object.prototype.hasOwnProperty.call(CONNECT_ERRORS, code) ? CONNECT_ERRORS[code] : CONNECT_ERROR_FALLBACK;

/** Why a connection in ERROR can't be used, from its last_error code. Codes are never shown as such. */
export const connectionErrorMessage = (code: string | null): string =>
  code === 'invalid_grant'
    ? "Google's sign-in for this account expired or was revoked, so agents can't use it."
    : "Google stopped accepting this connection, so agents can't use it.";
