// Plain words for what the Connections page shows: Google scopes and GitHub App permissions (when the gateway's action list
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

// GitHub App permissions, as the gateway stores them ("contents:write"). Reads are implied by writes.
const GITHUB_PERMISSION_WORDS: Record<string, string> = {
  'contents:read': 'Read code',
  'contents:write': 'Change code and branches',
  'issues:read': 'Read issues',
  'issues:write': 'Open and comment on issues',
  'pull_requests:read': 'Read pull requests',
  'pull_requests:write': 'Open and comment on pull requests',
};

/** "contents:write" -> "Change code and branches". Metadata and unknown permissions are left out. */
export function githubPermissionsInWords(scopes: string[]): string[] {
  const words: string[] = [];
  for (const scope of scopes) {
    const text = Object.prototype.hasOwnProperty.call(GITHUB_PERMISSION_WORDS, scope)
      ? GITHUB_PERMISSION_WORDS[scope]
      : null;
    if (text && !words.includes(text)) words.push(text);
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
      : provider === 'GitHub'
        ? 'GitHub didn\'t give Gatepoint lasting access: the GitHub App needs "Expire user authorization tokens" turned on. Ask whoever runs this Gatepoint server.'
        : `${provider} didn't give Gatepoint lasting access. Remove Gatepoint in your ${provider} account settings, then connect again.`,
  invalid_state: (tool) =>
    `That sign-in was opened twice or came from another window. Start again with Connect ${tool}.`,
  state_expired: (tool) => `That sign-in took too long. Start again with Connect ${tool}.`,
  google_error: (_tool, provider) => `${provider} reported a problem. Try again in a minute.`,
  token_exchange_failed: (_tool, provider) => `${provider} didn't accept the sign-in. Try again.`,
  invalid_id_token: (_tool, provider) => `Gatepoint couldn't confirm which ${provider} account this is. Try again.`,
  github_error: (_tool, provider) => `${provider} reported a problem. Try again in a minute.`,
  user_lookup_failed: (_tool, provider) => `Gatepoint couldn't confirm which ${provider} account this is. Try again.`,
  account_lookup_failed: (_tool, provider) =>
    `Gatepoint couldn't confirm which ${provider} account this is. Try again.`,
  required_scope_missing: (_tool, provider) =>
    `${provider} didn't give Gatepoint a permission it needs to see your account. Whoever set up the ${provider} app for this server should check its permissions (for Supabase: Projects: read). Then remove Gatepoint from the apps you authorized at ${provider} and connect again.`,
  app_not_installed: (tool) =>
    `The Gatepoint app wasn't installed on any GitHub account, so nothing was connected. Start again with Connect ${tool} and install it on the repositories agents may use.`,
  install_requested: () =>
    'The install is waiting for an owner of that GitHub organization to approve it. Connect again once they have.',
  // What to do next depends on who reads it: setupErrorNextStep.
  redirect_uri_mismatch: (_tool, provider) =>
    `${provider} refused the callback URL Gatepoint sent: it isn't registered on the ${provider} app.`,
  invalid_client: (_tool, provider) =>
    `${provider} doesn't recognize the app credentials saved in Gatepoint (the client ID or secret is wrong, the app was deleted, or it isn't allowed this kind of sign-in).`,
};

/**
 * Callback errors that mean the provider's app is set up wrong rather than anything the person did:
 * the page shows the fix (the callback URLs to register, the provider's settings, Edit setup) with them.
 */
export const SETUP_ERROR_CODES: ReadonlySet<string> = new Set(['redirect_uri_mismatch', 'invalid_client']);

/**
 * The next step after a setup error, for who is reading: an instance admin fixes it with what the
 * page shows next to the message (the callback URLs, Edit setup, or the server's environment when it
 * sets the provider); anyone else asks them.
 */
export const setupErrorNextStep = (
  code: string,
  provider: string,
  setup: { source: 'env' | 'dashboard' | 'none'; callbackUrls: number } | null,
): string =>
  !setup
    ? 'Ask whoever runs this Gatepoint server to check its setup.'
    : code === 'redirect_uri_mismatch'
      ? `Register ${setup.callbackUrls > 1 ? 'the callback URLs below' : 'the callback URL below'} at ${provider}, then connect again.`
      : setup.source === 'env'
        ? `This server's environment sets ${provider}: correct the values there and restart, then connect again.`
        : 'Check them in Edit setup, then connect again.';

/** The banner for a connect that left for the provider and never came back to Gatepoint. */
export const unfinishedConnectMessage = (provider: string, callbackUrls: number): string =>
  callbackUrls > 0
    ? `If you saw "redirect_uri mismatch" or "redirect_uri is not associated", add ${callbackUrls > 1 ? 'these callback URLs' : 'this callback URL'} at ${provider}:`
    : `If ${provider} showed an error about the redirect URI, ask whoever runs this Gatepoint server to check its ${provider} setup, then try again.`;

/** "Gmail couldn't be connected. Try again." */
export const connectErrorFallback = (tool: string) => `${tool} couldn't be connected. Try again.`;

// Any provider's "<provider>_error" (its consent screen or callback reported a problem).
const PROVIDER_ERROR = /^[a-z][a-z0-9]*_error$/;

// The code comes from the address bar, so only own keys count ("constructor" is not a code).
export const connectErrorMessage = (code: string, tool: string, provider: string): string =>
  Object.prototype.hasOwnProperty.call(CONNECT_ERRORS, code)
    ? CONNECT_ERRORS[code](tool, provider)
    : PROVIDER_ERROR.test(code)
      ? `${provider} reported a problem. Try again in a minute.`
      : connectErrorFallback(tool);

/** Why a connection in ERROR can't be used, from its last_error code. Codes are never shown as such. */
export const connectionErrorMessage = (code: string | null, provider: string): string =>
  code === 'invalid_grant' || code === 'bad_refresh_token'
    ? `${provider}'s sign-in for this account expired or was revoked, so agents can't use it.`
    : `${provider} stopped accepting this connection, so agents can't use it.`;
