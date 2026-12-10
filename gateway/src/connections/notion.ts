/**
 * Notion as a connect provider ("Connect Notion"): a public integration's authorization code grant on
 * the generic OAuth 2.0 helper (oauth2.ts). One connection per Notion workspace and user.
 *
 * Notion specifics, from its authorization guide:
 * - authorize at api.notion.com/v1/oauth/authorize with owner=user; the person picks which pages the
 *   integration may reach on Notion's own screen;
 * - the token endpoint takes JSON, with the client id and secret as HTTP Basic, and a Notion-Version;
 * - there are no OAuth scopes: the integration's capabilities are set once in its settings, so the
 *   connection is granted all three the actions use (read, insert and update content);
 * - the token response names the workspace and the user who installed it (owner.user), so no API call
 *   is needed to tell which account this is;
 * - a refresh token comes back for integrations that have them; otherwise the access token is kept
 *   and used until Notion refuses it (refreshToken "optional");
 * - POST /v1/oauth/revoke takes {token} with the same Basic auth, which the helper sends on disconnect.
 *
 * Credentials come from NOTION_CLIENT_ID and NOTION_CLIENT_SECRET, or the dashboard's Gateway setup
 * (NOTION_SETUP), read on every request so a save applies at once.
 */
import { NOTION_API_VERSION, NOTION_CAPABILITIES } from "@gatepoint/connectors";
import { z } from "zod";

import { providerCredentials } from "../providers/credentials";
import {
  createOAuth2Provider,
  OAuth2AuthorizationError,
  type OAuth2Account,
  type OAuth2ClientConfig,
  type OAuth2ProviderDefinition,
} from "./oauth2";
import { connectCallbackPath } from "../providers/callbackPaths";
import { getConfig } from "../config";

/** Connection.connectorId of a Notion connection. */
export const NOTION_PROVIDER_ID = "notion";
export const NOTION_CALLBACK_PATH = connectCallbackPath("notion");

export const NOTION_ENDPOINTS = Object.freeze({
  authUrl: "https://api.notion.com/v1/oauth/authorize",
  tokenUrl: "https://api.notion.com/v1/oauth/token",
  revokeUrl: "https://api.notion.com/v1/oauth/revoke",
});

/** This gateway's Notion integration, or null when its client id and secret are not set. */
export function notionClient(
  credentials: Readonly<Record<string, string>> | null,
  publicBaseUrl: string,
  /** Overrides NOTION_REDIRECT_URI (tests); null means none. */
  redirectUri?: string | null,
): OAuth2ClientConfig | null {
  const clientId = credentials?.clientId?.trim();
  const clientSecret = credentials?.clientSecret?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri:
      (redirectUri === undefined ? getConfig().connectProviders.redirectUris.notion : redirectUri) ??
      `${publicBaseUrl}${NOTION_CALLBACK_PATH}`,
    ...NOTION_ENDPOINTS,
  };
}

const tokenBodySchema = z.object({
  workspace_id: z.string().min(1).max(255),
  workspace_name: z.string().max(255).nullish(),
  owner: z
    .object({
      type: z.string().optional(),
      user: z
        .object({
          id: z.string().min(1).max(255),
          name: z.string().max(255).nullish(),
          person: z.object({ email: z.string().max(320).nullish() }).nullish(),
        })
        .nullish(),
    })
    .nullish(),
});

/**
 * Which workspace and user a token response is for. The account id is "<workspace>:<user>", so two
 * people installing the integration in one workspace get a connection each; the label is the user's
 * email, else the workspace's name.
 */
export function identifyNotionAccount(body: Record<string, unknown>): OAuth2Account {
  const parsed = tokenBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new OAuth2AuthorizationError("account_lookup_failed", "Notion did not say which workspace was connected.");
  }
  const { workspace_id, workspace_name, owner } = parsed.data;
  const user = owner?.user;
  return {
    externalAccountId: user ? `${workspace_id}:${user.id}` : workspace_id,
    externalEmail: (user?.person?.email || workspace_name || user?.name || `Notion workspace ${workspace_id}`)
      .trim()
      .toLowerCase(),
  };
}

/** The definition, with its client injectable for tests against a local server. */
export function notionDefinition(
  client: OAuth2ProviderDefinition["client"] = (config) =>
    notionClient(providerCredentials(NOTION_PROVIDER_ID), config.oauth.publicBaseUrl),
): OAuth2ProviderDefinition {
  return {
    id: NOTION_PROVIDER_ID,
    name: "Notion",
    client,
    notConfigured: "set NOTION_CLIENT_ID and NOTION_CLIENT_SECRET, or save them under Gateway setup",
    pkce: false,
    clientAuth: "basic",
    requestFormat: "json",
    tokenHeaders: { "Notion-Version": NOTION_API_VERSION },
    authorizeParams: { owner: "user" },
    identifyAccount: (tokens) => identifyNotionAccount(tokens.body),
    // Capabilities, not scopes: the integration has all three the actions use.
    grantedScopes: () => Object.values(NOTION_CAPABILITIES),
    refreshToken: "optional",
  };
}

export const notionProvider = createOAuth2Provider(notionDefinition());
