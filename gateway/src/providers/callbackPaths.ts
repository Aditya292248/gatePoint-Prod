// Gateway paths that providers redirect back to. No imports, so config.ts, the provider modules
// and providers/setup.ts can all use it without an import cycle.

/** Where /v1/connections/<provider>/start sends "Connect <provider>" back to. */
export function connectCallbackPath(provider: string): string {
  return `/v1/connections/${provider}/callback`;
}

export const GOOGLE_CALLBACK_PATH = connectCallbackPath("google");
/**
 * "Sign in with Google". GOOGLE_SIGNIN_REDIRECT_URI defaults to this path on the origin of
 * GOOGLE_REDIRECT_URI: both callbacks must land on the host that holds the browser's session
 * cookies (connecting needs the session; sign-in needs its binding cookie and sets the session).
 */
export const GOOGLE_SIGNIN_CALLBACK_PATH = "/v1/portal/google/callback";
export const GITHUB_CALLBACK_PATH = connectCallbackPath("github");
/** The Slack approvals app install (the workspace bot), not a person's Slack connection. */
export const SLACK_CALLBACK_PATH = "/v1/dashboard/slack/callback";
