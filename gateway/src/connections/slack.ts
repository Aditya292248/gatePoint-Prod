/**
 * Slack as a connect provider ("Connect Slack"): a definition on the generic OAuth 2.0 helper
 * (oauth2.ts) that gets a Slack *user* token, so agents read and post as the person who connected.
 * It uses the same Slack app as the approval cards (SLACK_CLIENT_ID / SLACK_CLIENT_SECRET, or the
 * dashboard's Slack setup), with one more redirect URL: <origin>/v1/connections/slack/callback.
 *
 * Slack specifics (docs.slack.dev, "Installing with OAuth"):
 * - user scopes go in `user_scope`, comma separated; `scope` is for bot scopes and is not sent;
 * - oauth.v2.access answers HTTP 200 with {"ok": false, "error"} on failure, and puts the user token
 *   under authed_user (access_token, scope comma separated, and with token rotation on, refresh_token
 *   and expires_in); a refresh may answer it at the top level, so both are read;
 * - without token rotation a user token never expires: no refresh token comes back and the access
 *   token itself is vaulted (refreshToken "optional");
 * - auth.revoke takes the token itself.
 *
 * Not available in CONNECTOR_MODE=fake (its placeholder client could only send people to slack.com).
 */
import { z } from "zod";

import type { Config } from "../config";
import { providerConfig } from "../providers/credentials";
import { createOAuth2Provider, OAuth2AuthorizationError, type OAuth2TokenSet } from "./oauth2";
import { connectCallbackPath } from "../providers/callbackPaths";

/** Connection.connectorId of a Slack connection. */
export const SLACK_PROVIDER_ID = "slack";

/** The connect callback, under the origin of the Slack app's approval redirect URL. */
export const SLACK_CONNECT_CALLBACK_PATH = connectCallbackPath("slack");

const userTokenSchema = z.object({
  access_token: z.string().min(1),
  scope: z.string().optional(),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
  token_type: z.string().optional(),
});

const tokenResponseSchema = z
  .object({
    ok: z.literal(true),
    authed_user: z
      .object({ id: z.string().min(1) })
      .merge(userTokenSchema.partial())
      .passthrough()
      .optional(),
    access_token: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

// Slack separates scopes with commas; the helper stores them space separated.
const spaceSeparated = (scope: string | undefined) =>
  scope === undefined
    ? undefined
    : scope
        .split(/[\s,]+/)
        .filter(Boolean)
        .join(" ");

/**
 * The user token from oauth.v2.access: authed_user's on a code exchange, or a top-level user token
 * on a refresh. A response with only a bot token (top-level, token_type "bot") is not one.
 */
export function parseSlackUserTokens(body: unknown): OAuth2TokenSet | undefined {
  const parsed = tokenResponseSchema.safeParse(body);
  if (!parsed.success) return undefined;
  const nested = userTokenSchema.safeParse(parsed.data.authed_user);
  const top = parsed.data.token_type === "user" ? userTokenSchema.safeParse(parsed.data) : undefined;
  const token = nested.success ? nested.data : top?.success ? top.data : undefined;
  if (!token) return undefined;
  const scope = spaceSeparated(token.scope);
  return {
    accessToken: token.access_token,
    ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
    ...(token.expires_in === undefined ? {} : { expiresInSeconds: token.expires_in }),
    ...(scope === undefined ? {} : { scope }),
    body: body as Record<string, unknown>,
  };
}

const accountSchema = z.object({
  authed_user: z.object({ id: z.string().min(1).max(64) }),
  team: z.object({ id: z.string().min(1).max(64), name: z.string().max(200).optional() }).nullish(),
  enterprise: z.object({ id: z.string().min(1).max(64), name: z.string().max(200).optional() }).nullish(),
});

/** The Slack client for connecting accounts, from the Slack app's settings; null in fake mode. */
function slackConnectClient(config: Config["slack"]) {
  if (!config || config.mode === "fake") return null;
  return {
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: new URL(SLACK_CONNECT_CALLBACK_PATH, config.redirectUri).toString(),
    authUrl: config.authorizeUrl,
    tokenUrl: `${config.apiUrl.replace(/\/+$/, "")}/oauth.v2.access`,
    revokeUrl: `${config.apiUrl.replace(/\/+$/, "")}/auth.revoke`,
  };
}

export const slackConnectProvider = createOAuth2Provider({
  id: SLACK_PROVIDER_ID,
  name: "Slack",
  // Env or dashboard (providers/credentials.ts), read on every request: a save applies at once.
  client: () => slackConnectClient(providerConfig("slack")),
  notConfigured: "set SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and SLACK_SIGNING_SECRET (or set Slack up in the dashboard)",
  pkce: false,
  clientAuth: "body",
  scopeParam: "user_scope",
  scopeSeparator: ",",
  parseTokens: parseSlackUserTokens,
  // One connection per person per workspace: a Slack user id is only unique within its workspace
  // (or Enterprise Grid org). Slack gives no email without the identity scopes, so the label is the
  // workspace's name.
  identifyAccount: (tokens) => {
    const parsed = accountSchema.safeParse(tokens.body);
    if (!parsed.success) {
      throw new OAuth2AuthorizationError("account_lookup_failed", "Slack did not say which user signed in.");
    }
    const { authed_user, team, enterprise } = parsed.data;
    const workspace = team?.id ?? enterprise?.id;
    if (!workspace) {
      throw new OAuth2AuthorizationError("account_lookup_failed", "Slack did not say which workspace this is.");
    }
    const name = team?.name ?? enterprise?.name ?? workspace;
    return { externalAccountId: `${workspace}:${authed_user.id}`, externalEmail: `${name} (Slack)` };
  },
  refreshToken: "optional",
});
