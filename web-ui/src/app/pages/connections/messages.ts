// Plain words for what the Connections page shows: Google scopes (when the gateway's action list
// is not available), why a connection stopped working, and what to do after a failed "Connect
// account" (the gateway's callback returns ?error=<code>&connector=<tool id>).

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

/** A failed connect, worded for the tool ("Gmail") and who signs in to it ("Google"). */
const CONNECT_ERRORS: Record<string, (tool: string, provider: string) => string> = {
  access_denied: (_tool, provider) =>
    `You chose not to allow access on ${provider}, so nothing was connected. You can try again whenever you're ready.`,
  scope_not_granted: (tool, provider) =>
    `${provider} connected, but the ${tool} permissions were unticked. Gatepoint needs at least one of them. Try again and leave the ${tool} boxes ticked.`,
  no_refresh_token: (_tool, provider) =>
    provider === 'Google'
      ? "Google didn't give Gatepoint lasting access. Remove Gatepoint at myaccount.google.com/permissions, then connect again."
      : `${provider} didn't give Gatepoint lasting access. Remove Gatepoint in your ${provider} account settings, then connect again.`,
  invalid_state: (tool) =>
    `That sign-in was opened twice or came from another window. Start again with Connect ${tool}.`,
  state_expired: (tool) => `That sign-in took too long. Start again with Connect ${tool}.`,
  google_error: (_tool, provider) => `${provider} reported a problem. Try again in a minute.`,
  token_exchange_failed: (_tool, provider) => `${provider} didn't accept the sign-in. Try again.`,
  invalid_id_token: (_tool, provider) => `Gatepoint couldn't confirm which ${provider} account this is. Try again.`,
};

/** "Gmail couldn't be connected. Try again." */
export const connectErrorFallback = (tool: string) => `${tool} couldn't be connected. Try again.`;

// The code comes from the address bar, so only own keys count ("constructor" is not a code).
export const connectErrorMessage = (code: string, tool: string, provider: string): string =>
  Object.prototype.hasOwnProperty.call(CONNECT_ERRORS, code)
    ? CONNECT_ERRORS[code](tool, provider)
    : connectErrorFallback(tool);

/** Why a connection in ERROR can't be used, from its last_error code. Codes are never shown as such. */
export const connectionErrorMessage = (code: string | null, provider: string): string =>
  code === 'invalid_grant'
    ? `${provider}'s sign-in for this account expired or was revoked, so agents can't use it.`
    : `${provider} stopped accepting this connection, so agents can't use it.`;
