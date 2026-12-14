// The connect providers this gateway knows: how each one's "Connect account" flow is set up, how a
// tool call gets an access token for one of its connections, and how a connection is disconnected.
// This is the only provider-specific table in the gateway; connectors name their provider in their
// manifest (connect.provider), and everything else (tool lists, consent, the dashboard, the
// pipeline) goes through here.
//
// A provider on the generic OAuth 2.0 helper (oauth2.ts) is one createOAuth2Provider definition plus
// one entry below (oauth2Entry); its /v1/connections/<id>/start and /callback routes are registered
// from this table (routes/connections/oauth2.ts).
import type { ConnectProvider } from "@gatepoint/connectors";
import type { Connection } from "@prisma/client";

import { getConfig, type Config } from "../config";
import { providerConfig } from "../providers/credentials";
import {
  ATLASSIAN_SETUP,
  DROPBOX_SETUP,
  GITHUB_SETUP,
  GOOGLE_SETUP,
  HUBSPOT_SETUP,
  LINEAR_SETUP,
  MICROSOFT_SETUP,
  NOTION_SETUP,
  SLACK_SETUP,
  SUPABASE_SETUP,
  type ProviderSetupSpec,
} from "../providers/setup";
import type { Logger } from "../lib/logger";
import type { ConnectionRef, UpstreamFailure } from "../pipeline/connectorRegistry";
import { atlassianProvider } from "./atlassian";
import { dropboxProvider } from "./dropbox";
import { revokeGitHubConnection } from "./github";
import { googleProvider } from "./google";
import { hubspotProvider } from "./hubspot";
import { providerOfConnectionKey } from "./keys";
import { linearProvider } from "./linear";
import { microsoftProvider } from "./microsoft";
import { notionProvider } from "./notion";
import { oauth2ConnectionFailure, type OAuth2Provider } from "./oauth2";
import { slackConnectProvider } from "./slack";
import { supabaseProvider } from "./supabase";

export interface ConnectProviderEntry {
  /** "Google": how the dashboard and messages name the account. */
  name: string;
  /** The provider's client (OAuth client, app credentials) is configured on this gateway. */
  configured(config: Config): boolean;
  /**
   * Whether connecting stores a credential in the vault, so it needs a vault key. Default true.
   * GitHub in CONNECTOR_MODE=fake stores a demo connection with no credential.
   */
  needsVault?(config: Config): boolean;
  /**
   * An access token for one tool call on one of its connections; forceRefresh after the upstream
   * refused the last one. Required for a connector that runs on its manifest's client kit.
   */
  accessToken?(ref: ConnectionRef, options: { log: Logger; forceRefresh?: boolean }): Promise<string>;
  /** What an error from accessToken means for the call; undefined when it is not one of its own. */
  connectionFailure?(error: unknown): UpstreamFailure | undefined;
  /** Disconnects one of its connections: REVOKED, upstream revoke (best effort), vault row deleted. */
  revoke(
    connection: Pick<Connection, "id" | "tenantId" | "connectorId" | "userId">,
    log: Logger,
    actor: { revokedByUserId: string | null },
  ): Promise<{ upstreamRevoked: boolean }>;
  /** The provider's flow, when it runs on the generic OAuth 2.0 helper. */
  oauth2?: OAuth2Provider;
  /**
   * What an admin fills in to configure the provider from the dashboard (providers/setup.ts): its
   * fields and their environment variables, callback URLs and where to create the app. A provider
   * with a setup block gets the dashboard form and GET/PUT /v1/admin/providers with no UI or route
   * code. Also list it in PROVIDER_SETUPS, and read its values with providerCredentials(), which
   * takes them from the environment (the spec's variables) or else the dashboard. Only Google,
   * GitHub and Slack also have a typed config (ENV_CONFIG in providers/credentials.ts and
   * providerConfigFromCredentials in config.ts); a new provider builds its client from the values,
   * as connections/linear.ts does, and lists its client id and secret in PROVIDER_VARIABLE_PAIRS in
   * config.ts.
   */
  setup?: ProviderSetupSpec;
  /**
   * Settings this gateway's configuration gives the connectors' clients for this provider (an API
   * address, result limits), as ConnectorClientOptions.settings; also handed to their fakes.
   */
  clientSettings?(config: Config): Readonly<Record<string, string | number>>;
}

/** The entry for a provider on the generic OAuth 2.0 helper. */
export function oauth2Entry(provider: OAuth2Provider): ConnectProviderEntry {
  return {
    name: provider.definition.name,
    configured: (config) => provider.definition.client(config) !== null,
    accessToken: async (ref, options) => (await provider.getAccessToken(ref, options)).accessToken,
    connectionFailure: oauth2ConnectionFailure,
    revoke: (connection, log, actor) => provider.revoke(connection, log, actor),
    oauth2: provider,
  };
}

/**
 * One entry per provider a connector can connect through. Partial on purpose: a provider added to
 * ConnectProvider before its entry here is listed as unavailable rather than breaking the build.
 */
export const CONNECT_PROVIDER_REGISTRY: Readonly<Partial<Record<ConnectProvider, ConnectProviderEntry>>> = {
  google: { ...oauth2Entry(googleProvider), setup: GOOGLE_SETUP },
  github: {
    name: "GitHub",
    configured: () => providerConfig("github") !== null,
    needsVault: () => providerConfig("github")?.mode !== "fake",
    setup: GITHUB_SETUP,
    // Its tool calls run on a hand-written adapter (pipeline/connectors/github.ts) with GitHub App tokens.
    revoke: (connection, log, actor) => revokeGitHubConnection(connection, log, actor),
  },
  // A user token from the Slack app that also sends approval requests (one setup for both).
  slack: { ...oauth2Entry(slackConnectProvider), setup: SLACK_SETUP },
  atlassian: { ...oauth2Entry(atlassianProvider), setup: ATLASSIAN_SETUP },
  dropbox: { ...oauth2Entry(dropboxProvider), setup: DROPBOX_SETUP },
  hubspot: { ...oauth2Entry(hubspotProvider), setup: HUBSPOT_SETUP },
  // One Microsoft account serves Outlook Mail and Outlook Calendar, as one Google account serves Gmail and the rest.
  microsoft: { ...oauth2Entry(microsoftProvider), setup: MICROSOFT_SETUP },
  notion: { ...oauth2Entry(notionProvider), setup: NOTION_SETUP },
  linear: { ...oauth2Entry(linearProvider), setup: LINEAR_SETUP },
  // An OAuth grant on one Supabase organization; its SQL runs through the Management API.
  supabase: {
    ...oauth2Entry(supabaseProvider),
    setup: SUPABASE_SETUP,
    clientSettings: (config) => ({ ...config.supabase }),
  },
};

/**
 * The registry entry for a provider id, if this gateway has one. A legacy Connection.connectorId
 * ("gmail") finds its provider's entry, so such a row can still be disconnected.
 */
export function providerEntry(provider: string): ConnectProviderEntry | undefined {
  const id = providerOfConnectionKey(provider);
  return Object.prototype.hasOwnProperty.call(CONNECT_PROVIDER_REGISTRY, id)
    ? CONNECT_PROVIDER_REGISTRY[id as ConnectProvider]
    : undefined;
}

/** Every provider on the generic OAuth 2.0 helper, for the connect routes. */
export function oauth2Providers(): OAuth2Provider[] {
  return Object.values(CONNECT_PROVIDER_REGISTRY).flatMap((entry) => (entry?.oauth2 ? [entry.oauth2] : []));
}

/** The provider's client is configured, and (when it stores one) the vault has a key for the sign-in. */
export function connectAvailable(provider: ConnectProvider): boolean {
  const config = getConfig();
  const entry = providerEntry(provider);
  if (!entry?.configured(config)) return false;
  return entry.needsVault?.(config) === false || config.vault.configured;
}
