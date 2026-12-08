// What each provider's OAuth app needs, as data: the fields an admin fills in (and the environment
// variable that sets each one instead), the callback URLs to register with the provider, and where
// to create the app. The dashboard's Gateway setup form, GET /v1/admin/providers and the credential
// resolver (./credentials.ts) are all generated from these blocks, so a new provider adds one block
// here (and points its ConnectProviderEntry.setup at it) with no settings UI or route of its own.
//
// Plain data with no imports on purpose: the provider modules (connections/google.ts and friends)
// read their credentials through credentials.ts, which reads these specs, so they cannot live in the
// registry module without an import cycle.

/** One credential an admin enters, e.g. the OAuth client id. */
export interface ProviderSetupField {
  /** The key in the stored values, and the property of the provider's config it fills: "clientId". */
  key: string;
  /** "Client ID" */
  label: string;
  /** The environment variable that sets it instead: "GOOGLE_CLIENT_ID". */
  env: string;
  /** Never sent back by the API once saved (shown as "set"). */
  secret?: boolean;
}

/** A provider's dashboard setup. Every field is required. */
export interface ProviderSetupSpec {
  /** "Google": how the setup form names the provider. */
  name: string;
  /** What the app is for, in one sentence, for the setup form. */
  purpose: string;
  fields: readonly ProviderSetupField[];
  /** Gateway paths to register with the provider as callback (redirect) URLs, under PUBLIC_BASE_URL. */
  callbackPaths: readonly string[];
  /** Where an admin creates the app. */
  docsUrl: string;
  /** A one-click flow that creates the app and saves its credentials (the GitHub App manifest flow). */
  createApp?: "github";
}

export const GOOGLE_SETUP: ProviderSetupSpec = {
  name: "Google",
  purpose: "An OAuth client for connecting Google accounts (Gmail, Calendar) and Sign in with Google.",
  fields: [
    { key: "clientId", label: "Client ID", env: "GOOGLE_CLIENT_ID" },
    { key: "clientSecret", label: "Client secret", env: "GOOGLE_CLIENT_SECRET", secret: true },
  ],
  callbackPaths: ["/v1/connections/google/callback", "/v1/portal/google/callback"],
  docsUrl: "https://console.cloud.google.com/apis/credentials",
};

export const GITHUB_SETUP: ProviderSetupSpec = {
  name: "GitHub",
  purpose: "A GitHub App that people install on the repositories their agents may use.",
  fields: [
    { key: "appId", label: "App ID", env: "GITHUB_APP_ID" },
    { key: "clientId", label: "Client ID", env: "GITHUB_APP_CLIENT_ID" },
    { key: "clientSecret", label: "Client secret", env: "GITHUB_APP_CLIENT_SECRET", secret: true },
    { key: "slug", label: "App slug (its URL name)", env: "GITHUB_APP_SLUG" },
  ],
  callbackPaths: ["/v1/connections/github/callback"],
  docsUrl: "https://github.com/settings/apps/new",
  createApp: "github",
};

export const DROPBOX_SETUP: ProviderSetupSpec = {
  name: "Dropbox",
  purpose:
    "A Dropbox app (scoped access) for connecting Dropbox accounts. Give it the files.metadata.read, files.content.read, files.content.write, sharing.read and sharing.write permissions.",
  fields: [
    { key: "appKey", label: "App key", env: "DROPBOX_APP_KEY" },
    { key: "appSecret", label: "App secret", env: "DROPBOX_APP_SECRET", secret: true },
  ],
  callbackPaths: ["/v1/connections/dropbox/callback"],
  docsUrl: "https://www.dropbox.com/developers/apps/create",
};

export const SLACK_SETUP: ProviderSetupSpec = {
  name: "Slack",
  purpose: "A Slack app that posts approval requests to a channel, where reviewers approve or deny them.",
  fields: [
    { key: "clientId", label: "Client ID", env: "SLACK_CLIENT_ID" },
    { key: "clientSecret", label: "Client secret", env: "SLACK_CLIENT_SECRET", secret: true },
    { key: "signingSecret", label: "Signing secret", env: "SLACK_SIGNING_SECRET", secret: true },
  ],
  callbackPaths: ["/v1/dashboard/slack/callback"],
  docsUrl: "https://api.slack.com/apps",
};

/**
 * Every provider the dashboard can configure, in the order the setup form lists them. Google and
 * GitHub are connect providers (their registry entries point here too); Slack is not one (it sends
 * approvals, it does not connect accounts), so it is only listed here.
 */
export const PROVIDER_SETUPS: Readonly<Record<string, ProviderSetupSpec>> = {
  google: GOOGLE_SETUP,
  github: GITHUB_SETUP,
  dropbox: DROPBOX_SETUP,
  slack: SLACK_SETUP,
};

/** The setup spec for a provider id, if the dashboard can configure it. */
export function providerSetup(id: string): ProviderSetupSpec | undefined {
  return Object.prototype.hasOwnProperty.call(PROVIDER_SETUPS, id) ? PROVIDER_SETUPS[id] : undefined;
}
