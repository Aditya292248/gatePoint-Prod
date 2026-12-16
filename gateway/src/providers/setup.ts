// What each provider's OAuth app needs, as data: the fields an admin fills in (and the environment
// variable that sets each one instead), the callback URLs to register with the provider, and where
// to create the app. The dashboard's Gateway setup form, GET /v1/admin/providers and the credential
// resolver (./credentials.ts) are all generated from these blocks, so a new provider adds one block
// here (and points its ConnectProviderEntry.setup at it) with no settings UI or route of its own.
//
// Plain data on purpose: the provider modules (connections/google.ts and friends) read their
// credentials through credentials.ts, which reads these specs, so they cannot live in the registry
// module without an import cycle. The only imports are ./verify, the live checks, which imports nothing
// at run time, and ./callbackPaths, which imports nothing.
import {
  connectCallbackPath,
  GITHUB_CALLBACK_PATH,
  GOOGLE_CALLBACK_PATH,
  GOOGLE_SIGNIN_CALLBACK_PATH,
  SLACK_CALLBACK_PATH,
} from "./callbackPaths";
import { verifyGitHubApp, verifyGoogleClient } from "./verify";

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
  /**
   * The shape every real value has, checked before anything is stored or sent to the provider
   * (checkProviderValues). Only for shapes the provider guarantees, so no real value is refused.
   */
  pattern?: RegExp;
  /** Why a value that does not match `pattern` is wrong: "Google client IDs end in .apps.googleusercontent.com." */
  patternHint?: string;
}

/** What a provider's live check found. */
export type ProviderVerifyResult =
  | { ok: true }
  /** The provider refused the values: wrong client id, wrong secret, an App ID of another app. */
  | { ok: false; reason: "rejected"; fields: readonly string[]; message: string }
  /** The provider answered, but not in a way that says whether the values are right (a 5xx, a rate limit). */
  | { ok: false; reason: "unverifiable"; message: string };

export interface ProviderVerifyContext {
  /** fetch with the check's timeout. Throws when the provider cannot be reached in time. */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /**
   * The string settings of the provider's config built from the values (tokenUrl, apiUrl, webUrl,
   * redirectUri...), so a check calls the endpoints the gateway will use, including the ones the
   * environment points at a stand-in (GOOGLE_TOKEN_URL, GITHUB_API_URL). Empty for a provider
   * config.ts does not parse.
   */
  settings: Readonly<Record<string, string>>;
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
  /**
   * A live check that the provider accepts the values, run before they are stored. Must not change
   * anything at the provider (e.g. a token request with a code that cannot exist) and must decide on
   * documented answers only: anything else is "unverifiable", never "rejected". A provider with no
   * cheap side-effect-free check leaves it out and relies on `pattern`.
   */
  verify?(values: Readonly<Record<string, string>>, ctx: ProviderVerifyContext): Promise<ProviderVerifyResult>;
}

export const GOOGLE_SETUP: ProviderSetupSpec = {
  name: "Google",
  purpose:
    "An OAuth client for connecting Google accounts (Gmail, Calendar, Drive, Sheets) and Sign in with Google. Enable the Gmail, Calendar, Drive and Sheets APIs on its project.",
  fields: [
    {
      key: "clientId",
      label: "Client ID",
      env: "GOOGLE_CLIENT_ID",
      pattern: /\.apps\.googleusercontent\.com$/,
      patternHint: "Google client IDs end in .apps.googleusercontent.com.",
    },
    { key: "clientSecret", label: "Client secret", env: "GOOGLE_CLIENT_SECRET", secret: true },
  ],
  callbackPaths: [GOOGLE_CALLBACK_PATH, GOOGLE_SIGNIN_CALLBACK_PATH],
  docsUrl: "https://console.cloud.google.com/apis/credentials",
  verify: verifyGoogleClient,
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
  callbackPaths: [GITHUB_CALLBACK_PATH],
  docsUrl: "https://github.com/settings/apps/new",
  createApp: "github",
  verify: verifyGitHubApp,
};

export const DROPBOX_SETUP: ProviderSetupSpec = {
  name: "Dropbox",
  purpose:
    "A Dropbox app (scoped access) for connecting Dropbox accounts. Give it the files.metadata.read, files.content.read, files.content.write, sharing.read and sharing.write permissions.",
  fields: [
    { key: "appKey", label: "App key", env: "DROPBOX_APP_KEY" },
    { key: "appSecret", label: "App secret", env: "DROPBOX_APP_SECRET", secret: true },
  ],
  callbackPaths: [connectCallbackPath("dropbox")],
  docsUrl: "https://www.dropbox.com/developers/apps/create",
};

export const HUBSPOT_SETUP: ProviderSetupSpec = {
  name: "HubSpot",
  purpose: "A HubSpot public app for connecting HubSpot accounts (CRM contacts, companies and deals).",
  fields: [
    { key: "clientId", label: "Client ID", env: "HUBSPOT_CLIENT_ID" },
    { key: "clientSecret", label: "Client secret", env: "HUBSPOT_CLIENT_SECRET", secret: true },
  ],
  callbackPaths: [connectCallbackPath("hubspot")],
  docsUrl: "https://developers.hubspot.com/docs/guides/apps/authentication/working-with-oauth",
};

export const SLACK_SETUP: ProviderSetupSpec = {
  name: "Slack",
  purpose:
    "A Slack app that posts approval requests to a channel, and lets people connect Slack so agents can read and post messages as them.",
  fields: [
    {
      key: "clientId",
      label: "Client ID",
      env: "SLACK_CLIENT_ID",
      pattern: /^\d+\.\d+$/,
      patternHint: "Slack client IDs are two numbers joined by a dot, like 1234567890.1234567890.",
    },
    { key: "clientSecret", label: "Client secret", env: "SLACK_CLIENT_SECRET", secret: true },
    { key: "signingSecret", label: "Signing secret", env: "SLACK_SIGNING_SECRET", secret: true },
  ],
  callbackPaths: [SLACK_CALLBACK_PATH, connectCallbackPath("slack")],
  docsUrl: "https://api.slack.com/apps",
  // No live check: oauth.v2.access looks at the code before the client, so a request with a made-up
  // code answers invalid_code whatever the client id and secret are (tried December 2026), and the
  // signing secret is only ever used to check Slack's own requests. The first "Add to Slack" install
  // is the check.
};

export const ATLASSIAN_SETUP: ProviderSetupSpec = {
  name: "Atlassian",
  purpose:
    "An OAuth 2.0 (3LO) app for connecting Jira. Give it the Jira API permissions read:jira-work, write:jira-work and read:jira-user.",
  fields: [
    { key: "clientId", label: "Client ID", env: "ATLASSIAN_CLIENT_ID" },
    { key: "clientSecret", label: "Secret", env: "ATLASSIAN_CLIENT_SECRET", secret: true },
  ],
  callbackPaths: [connectCallbackPath("atlassian")],
  docsUrl: "https://developer.atlassian.com/console/myapps/",
};

export const MICROSOFT_SETUP: ProviderSetupSpec = {
  name: "Microsoft",
  purpose:
    "A Microsoft Entra app registration (any account type) for connecting Outlook Mail and Outlook Calendar. Give it the delegated Microsoft Graph permissions offline_access, User.Read, Mail.Read, Mail.ReadWrite, Mail.Send, Calendars.Read and Calendars.ReadWrite.",
  fields: [
    {
      key: "clientId",
      label: "Application (client) ID",
      env: "MICROSOFT_CLIENT_ID",
      pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      patternHint: "Microsoft application IDs are GUIDs, like 00000000-0000-0000-0000-000000000000.",
    },
    { key: "clientSecret", label: "Client secret value", env: "MICROSOFT_CLIENT_SECRET", secret: true },
  ],
  callbackPaths: [connectCallbackPath("microsoft")],
  docsUrl: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
};

export const NOTION_SETUP: ProviderSetupSpec = {
  name: "Notion",
  purpose:
    "A public Notion integration for connecting Notion workspaces. Give it the Read content, Insert content and Update content capabilities.",
  fields: [
    { key: "clientId", label: "OAuth client ID", env: "NOTION_CLIENT_ID" },
    { key: "clientSecret", label: "OAuth client secret", env: "NOTION_CLIENT_SECRET", secret: true },
  ],
  callbackPaths: [connectCallbackPath("notion")],
  docsUrl: "https://www.notion.so/profile/integrations",
};

export const LINEAR_SETUP: ProviderSetupSpec = {
  name: "Linear",
  purpose: "A Linear OAuth application for connecting Linear workspaces (issues and comments).",
  fields: [
    { key: "clientId", label: "Client ID", env: "LINEAR_CLIENT_ID" },
    { key: "clientSecret", label: "Client secret", env: "LINEAR_CLIENT_SECRET", secret: true },
  ],
  callbackPaths: [connectCallbackPath("linear")],
  docsUrl: "https://linear.app/settings/api/applications/new",
};

export const SUPABASE_SETUP: ProviderSetupSpec = {
  name: "Supabase",
  purpose:
    "A Supabase OAuth app (Organization settings > OAuth Apps) for connecting Supabase organizations. Give it the scopes Projects: read, Database: read and write, and Environment: read (add Edge Functions: read to let agents list Edge Functions). People connect it; nobody enters a project API key, and a service_role key must never be given to an agent: it bypasses Row Level Security.",
  fields: [
    {
      key: "clientId",
      label: "Client ID",
      env: "SUPABASE_CLIENT_ID",
      pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      patternHint: "Supabase OAuth client IDs are UUIDs, like 00000000-0000-0000-0000-000000000000.",
    },
    { key: "clientSecret", label: "Client secret", env: "SUPABASE_CLIENT_SECRET", secret: true },
  ],
  callbackPaths: ["/v1/connections/supabase/callback"],
  docsUrl: "https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration",
};

/**
 * Every provider the dashboard can configure, in the order the setup form lists them. Slack's app
 * also sends approval requests.
 */
export const PROVIDER_SETUPS: Readonly<Record<string, ProviderSetupSpec>> = {
  google: GOOGLE_SETUP,
  github: GITHUB_SETUP,
  dropbox: DROPBOX_SETUP,
  slack: SLACK_SETUP,
  atlassian: ATLASSIAN_SETUP,
  hubspot: HUBSPOT_SETUP,
  microsoft: MICROSOFT_SETUP,
  notion: NOTION_SETUP,
  linear: LINEAR_SETUP,
  supabase: SUPABASE_SETUP,
};

/** The setup spec for a provider id, if the dashboard can configure it. */
export function providerSetup(id: string): ProviderSetupSpec | undefined {
  return Object.prototype.hasOwnProperty.call(PROVIDER_SETUPS, id) ? PROVIDER_SETUPS[id] : undefined;
}
