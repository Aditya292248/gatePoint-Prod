/**
 * Atlassian as a connect provider ("Connect Jira"): OAuth 2.0 (3LO) on the generic helper (oauth2.ts).
 * One connection per Atlassian account serves every connector whose manifest connects through
 * "atlassian" (Jira today).
 *
 * Atlassian specifics, from its 3LO documentation:
 * - authorize at auth.atlassian.com/authorize with audience=api.atlassian.com and prompt=consent; the
 *   person picks the Jira site on Atlassian's consent screen;
 * - the token endpoint takes JSON with the client id and secret in the body;
 * - offline_access gives a refresh token, and refresh tokens rotate: every refresh returns a new one
 *   and the old one stops working after a short reuse window. The helper stores the new one each time
 *   (and re-reads the vault when a concurrent refresh already rotated it). An unused refresh token
 *   expires after 90 days, which surfaces as invalid_grant and marks the connection ERROR;
 * - there is no revocation endpoint, so disconnecting forgets the token here only (people remove the
 *   app under Connected apps in their Atlassian account);
 * - the token names no site: the account and site are read from accessible-resources and the site's
 *   /myself, which the connector's own client also uses for every call (JiraRestClient).
 */
import { ATLASSIAN_API_BASE_URL, JiraApiError, jiraConnectionAccountId, JiraRestClient } from "@gatepoint/connectors";

import { getConfig } from "../config";
import { providerCredentials } from "../providers/credentials";
import {
  createOAuth2Provider,
  OAuth2AuthorizationError,
  type OAuth2ClientConfig,
  type OAuth2ProviderDefinition,
} from "./oauth2";
import { connectCallbackPath } from "../providers/callbackPaths";

/** Connection.connectorId of an Atlassian connection: the provider, shared by its connectors. */
export const ATLASSIAN_PROVIDER_ID = "atlassian";
export const ATLASSIAN_CALLBACK_PATH = connectCallbackPath("atlassian");

export interface AtlassianEndpoints {
  authUrl: string;
  tokenUrl: string;
  /** Where accessible-resources and the Jira REST API live. */
  apiBaseUrl: string;
}

export const ATLASSIAN_ENDPOINTS: AtlassianEndpoints = {
  authUrl: "https://auth.atlassian.com/authorize",
  tokenUrl: "https://auth.atlassian.com/oauth/token",
  apiBaseUrl: ATLASSIAN_API_BASE_URL,
};

/** The gateway's Atlassian OAuth client: env or dashboard (providers/credentials.ts), read on every request. */
export function atlassianClient(endpoints: AtlassianEndpoints = ATLASSIAN_ENDPOINTS): OAuth2ClientConfig | null {
  const values = providerCredentials(ATLASSIAN_PROVIDER_ID);
  if (!values?.clientId || !values.clientSecret) return null;
  return {
    clientId: values.clientId,
    clientSecret: values.clientSecret,
    // Like GOOGLE_REDIRECT_URI: the callback must be on the host that holds the dashboard session.
    redirectUri:
      getConfig().connectProviders.redirectUris.atlassian ??
      `${getConfig().oauth.publicBaseUrl}${ATLASSIAN_CALLBACK_PATH}`,
    authUrl: endpoints.authUrl,
    tokenUrl: endpoints.tokenUrl,
  };
}

/** The definition, with its endpoints and client injectable for tests against a local server. */
export function atlassianDefinition(
  endpoints: AtlassianEndpoints = ATLASSIAN_ENDPOINTS,
  client: OAuth2ProviderDefinition["client"] = () => atlassianClient(endpoints),
): OAuth2ProviderDefinition {
  return {
    id: ATLASSIAN_PROVIDER_ID,
    name: "Atlassian",
    client,
    notConfigured: "set ATLASSIAN_CLIENT_ID and ATLASSIAN_CLIENT_SECRET, or save them under Gateway setup",
    // A refresh token, and reading the connected user (/myself) to tell which account this is.
    identityScopes: ["offline_access", "read:jira-user"],
    pkce: false,
    clientAuth: "body",
    requestFormat: "json",
    authorizeParams: { audience: "api.atlassian.com", prompt: "consent" },
    identifyAccount: async (tokens) => {
      const api = new JiraRestClient({ getAccessToken: () => tokens.accessToken, baseUrl: endpoints.apiBaseUrl });
      try {
        // site() refuses a grant with no Jira site, or several (Gatepoint acts on one).
        const site = await api.site();
        const user = await api.myself();
        return {
          // The site too, so the connection stays on the site it was made for (jiraCloudIdOf).
          externalAccountId: jiraConnectionAccountId(site.cloudId, user.accountId),
          externalEmail: user.email || user.displayName || user.accountId,
        };
      } catch (error) {
        throw new OAuth2AuthorizationError(
          "account_lookup_failed",
          error instanceof JiraApiError ? error.message : "Could not read the Atlassian account.",
        );
      }
    },
    refreshToken: "required",
  };
}

export const atlassianProvider = createOAuth2Provider(atlassianDefinition());
