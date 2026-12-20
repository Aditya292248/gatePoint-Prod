import { DROPBOX_API_BASE_URL, GITHUB_API_BASE_URL, SLACK_API_URL } from "@gatepoint/connectors";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { applyBootstrapSecretsOnce } from "./lib/bootstrapSecrets";
import { parseEd25519SigningKey, type Ed25519SigningKey } from "./lib/ed25519";
import { parseCorsOrigins, parsePositiveInt, parseTrustProxy } from "./utils/httpConfig";
import { parseAllowedIps } from "./utils/rootScope";
import { parseSignupAllowList, type SignupAllowList } from "./utils/signupAllowList";
import { VAULT_KEY_BYTES, VaultKeyring } from "./vault/keyring";
import {
  GITHUB_CALLBACK_PATH,
  GOOGLE_CALLBACK_PATH,
  GOOGLE_SIGNIN_CALLBACK_PATH,
  SLACK_CALLBACK_PATH,
} from "./providers/callbackPaths";

export { GITHUB_CALLBACK_PATH, GOOGLE_CALLBACK_PATH, GOOGLE_SIGNIN_CALLBACK_PATH, SLACK_CALLBACK_PATH };

/**
 * Gateway configuration: every environment variable the gateway reads at startup,
 * validated once and exposed as one frozen, typed object.
 */

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  PORT: z.string().optional(),
  // GW_CA_ED25519_PRIVATE_B64 and GW_CA_ED25519_PUBLIC_B64 are parsed by parseEd25519SigningKey
  // below into `caSigningKey`, and deliberately not part of `env`, so the private key is not passed around.
  ROOT_ADMIN_TOKEN: z.string().min(1, "ROOT_ADMIN_TOKEN is required for tenant creation"),
  ROOT_ADMIN_ALLOWED_IPS: z.string().optional(),
  WEBHOOK_URL: z.string().url().optional(),
  WEBHOOK_SECRET: z.string().optional(),
  CORS_ORIGINS: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  RATE_LIMIT_PORTAL_AUTH_PER_MIN: z.string().optional(),
  COOKIE_SECURE: z.string().optional(),
  SHUTDOWN_TIMEOUT_MS: z.string().optional(),
  SHUTDOWN_DRAIN_DELAY_MS: z.string().optional(),
  NODE_ENV: z.string().optional(),
  // The vault's KEKs are VAULT_KEK_V1, VAULT_KEK_V2, ...: parsed by parseVaultKeyring below,
  // and deliberately not part of `env`, so the raw key strings are not passed around.
  VAULT_KEK_CURRENT_VERSION: z.string().optional(),
  // GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_{,SIGNIN_}REDIRECT_URI and GOOGLE_{AUTH,TOKEN,REVOKE,JWKS}_URL
  // are parsed by parseGoogleOAuth below into `google`, and deliberately not part of `env`, so
  // the client secret is not passed around.
  WEB_APP_URL: z.string().optional(),
  // Parsed by parseSignupAllowList into `signupAllowList`.
  SIGNUP_ALLOWED_EMAILS: z.string().optional(),
  // CONNECTOR_MODE and GMAIL_API_URL are parsed by parseConnectors below into `connectors`.
  CONNECTOR_MODE: z.string().optional(),
  GMAIL_API_URL: z.string().optional(),
  // "true" makes Sign in with Google use a fixed fake identity when no Google client is set.
  GOOGLE_SIGNIN_FAKE: z.string().optional(),
  // "true" turns on the invitation-only hosted demo (src/demo); parsed by parseDemo into `demo`.
  DEMO_MODE: z.string().optional(),
  // PUBLIC_BASE_URL and OAUTH_CIMD_DEV_ALLOW_HOSTS are parsed by parseOAuthServer below.
  PUBLIC_BASE_URL: z.string().optional(),
  OAUTH_CIMD_DEV_ALLOW_HOSTS: z.string().optional(),
  RATE_LIMIT_OAUTH_PER_MIN: z.string().optional(),
  // GITHUB_APP_{ID,CLIENT_ID,CLIENT_SECRET,SLUG}, GITHUB_REDIRECT_URI and GITHUB_{WEB,API}_URL are
  // parsed by parseGitHubApp below into `github`, and deliberately not part of `env`.
  // SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, SLACK_SIGNING_SECRET, SLACK_REDIRECT_URI and
  // SLACK_{AUTHORIZE,API}_URL are parsed by parseSlack below into `slack`, and deliberately not
  // part of `env`, so the secrets are not passed around.
  // APPROVAL_{HOLD,POLL,EXPIRY}_MS and DATABASE_LISTEN_URL are parsed by parseApprovals below
  // into `approvals`; DATABASE_LISTEN_URL is not part of `env` because it carries a password.
  // APPROVAL_CAP_PER_{AGENT,TENANT} are parsed by parseApprovalCap below into `approvalCap`.
  // SUPABASE_API_URL and SUPABASE_{MAX_ROWS,MAX_RESULT_BYTES,MAX_RESPONSE_BYTES,TIMEOUT_MS} are parsed
  // by parseSupabase below into `supabase`; SUPABASE_CLIENT_ID and SUPABASE_CLIENT_SECRET are read
  // through providers/credentials.ts.
});

export type Env = z.infer<typeof envSchema>;

// The web-ui sends credentials, so CORS is always configured with credentials: true.
export const CORS_CREDENTIALS = true;

export const DEFAULT_PORT = 3000;

export const GOOGLE_ENDPOINT_DEFAULTS = Object.freeze({
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  revokeUrl: "https://oauth2.googleapis.com/revoke",
  jwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
});

/** Google OAuth client settings, present only when GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set. */
export interface GoogleOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  /** "Connect Gmail" callback. Must match an "Authorized redirect URI" of the OAuth client exactly. */
  readonly redirectUri: string;
  /** "Sign in with Google" callback (GOOGLE_SIGNIN_REDIRECT_URI); also an "Authorized redirect URI". */
  readonly signInRedirectUri: string;
  /** Overridable so tests (and staging) can point at a stand-in for Google. */
  readonly authUrl: string;
  readonly tokenUrl: string;
  readonly revokeUrl: string;
  /** Google's signing keys, for verifying sign-in id_tokens. */
  readonly jwksUrl: string;
}
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

export const CONNECTOR_MODES = ["real", "fake"] as const;
export type ConnectorMode = (typeof CONNECTOR_MODES)[number];
export const DEFAULT_GMAIL_API_URL = "https://gmail.googleapis.com";

/** How connector actions reach their upstream APIs. */
export interface ConnectorsConfig {
  /**
   * "real" (the default): call Gmail's REST API with the user's vaulted Google credential.
   * "fake": an in-memory demo mailbox per connection (FakeGmailClient), for tests, CI and the
   * offline demo. Nothing leaves the process and no Google credential is read.
   */
  readonly mode: ConnectorMode;
  /** Gmail REST API base URL. Overridable so tests can point at a local stand-in. */
  readonly gmailApiUrl: string;
}

// ---- Rate limits on MCP tool calls ---------------------------------------------------------------
// Per (tenant, agent), counted in Postgres so every gateway instance shares them (src/limits).

/**
 * The invitation-only hosted demo (src/demo, docs/demo.md). DEMO_MODE=true lets invitation links
 * create private demo workspaces with the simulated mailbox, so it needs CONNECTOR_MODE=fake.
 */
export interface DemoConfig {
  readonly enabled: boolean;
}

/** One bucket of a tool-call rate limit. */
export interface ToolCallBucketLimit {
  /** Sustained calls per minute; 0 turns this bucket off. */
  readonly perMinute: number;
  /** How many calls the agent can make back to back before perMinute paces it. At least 1. */
  readonly burst: number;
}

/**
 * Two separate buckets: "write" for WRITE and DESTRUCTIVE actions (sending, drafting, changing
 * things), "read" for everything else (READ actions, gatepoint_await_approval, unknown tool
 * names). A call counts against one bucket only.
 */
export interface ToolCallRateLimitsConfig {
  readonly read: ToolCallBucketLimit;
  readonly write: ToolCallBucketLimit;
}

export const TOOL_CALL_RATE_LIMIT_DEFAULTS: ToolCallRateLimitsConfig = Object.freeze({
  read: Object.freeze({ perMinute: 30, burst: 10 }),
  write: Object.freeze({ perMinute: 10, burst: 3 }),
});

/** An optional whole number from `minimum` to 10000; unset or empty means `fallback`. */
const toolCallRateNumber = (minimum: number, fallback: number) =>
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      const trimmed = value?.trim();
      if (!trimmed) return fallback;
      if (!/^\d+$/.test(trimmed) || Number(trimmed) < minimum || Number(trimmed) > 10_000) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `must be a whole number from ${minimum} to 10000` });
        return z.NEVER;
      }
      return Number(trimmed);
    });

const toolCallRateLimitsSchema = z.object({
  RATE_LIMIT_TOOL_CALLS_PER_MIN: toolCallRateNumber(0, TOOL_CALL_RATE_LIMIT_DEFAULTS.read.perMinute),
  RATE_LIMIT_TOOL_CALLS_BURST: toolCallRateNumber(1, TOOL_CALL_RATE_LIMIT_DEFAULTS.read.burst),
  RATE_LIMIT_WRITE_TOOL_CALLS_PER_MIN: toolCallRateNumber(0, TOOL_CALL_RATE_LIMIT_DEFAULTS.write.perMinute),
  RATE_LIMIT_WRITE_TOOL_CALLS_BURST: toolCallRateNumber(1, TOOL_CALL_RATE_LIMIT_DEFAULTS.write.burst),
});

/** Reads RATE_LIMIT_{,WRITE_}TOOL_CALLS_{PER_MIN,BURST}. */
function parseToolCallRateLimits(source: NodeJS.ProcessEnv, issues: string[]): ToolCallRateLimitsConfig {
  const parsed = toolCallRateLimitsSchema.safeParse(source);
  if (!parsed.success) {
    issues.push(...parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}.`));
    return TOOL_CALL_RATE_LIMIT_DEFAULTS;
  }
  const values = parsed.data;
  return Object.freeze({
    read: Object.freeze({ perMinute: values.RATE_LIMIT_TOOL_CALLS_PER_MIN, burst: values.RATE_LIMIT_TOOL_CALLS_BURST }),
    write: Object.freeze({
      perMinute: values.RATE_LIMIT_WRITE_TOOL_CALLS_PER_MIN,
      burst: values.RATE_LIMIT_WRITE_TOOL_CALLS_BURST,
    }),
  });
}

// ---- End of rate limits on MCP tool calls --------------------------------------------------------

// ---- Approval sweeper ----------------------------------------------------------------------------
// A periodic job in every gateway instance (src/approvals/sweeper.ts).

export const APPROVAL_SWEEPER_DEFAULTS = Object.freeze({ intervalMs: 30_000, stuckAfterMs: 10 * 60_000 });
/**
 * The shortest TOOL_CALL_STUCK_AFTER_MS. A live call can take a while: a Google token refresh plus
 * a forward's two Gmail requests, each allowed 20 s (pipeline/gmailRestClient.ts). Marking a call
 * that is still running as OUTCOME_UNKNOWN would hide its real outcome from the agent.
 */
export const MIN_TOOL_CALL_STUCK_AFTER_MS = 2 * 60_000;

export interface ApprovalSweeperConfig {
  /**
   * APPROVAL_SWEEP_INTERVAL_MS: how often each instance expires approvals nobody decided in time
   * and marks stuck calls OUTCOME_UNKNOWN. 0 turns the sweeper off in this instance.
   */
  readonly intervalMs: number;
  /**
   * TOOL_CALL_STUCK_AFTER_MS: a call still EXECUTING this long after it started is taken to have
   * died with its gateway, and becomes OUTCOME_UNKNOWN. It is never retried.
   */
  readonly stuckAfterMs: number;
}

/** Reads APPROVAL_SWEEP_INTERVAL_MS and TOOL_CALL_STUCK_AFTER_MS. */
function parseApprovalSweeper(source: NodeJS.ProcessEnv, issues: string[]): ApprovalSweeperConfig {
  const read = (name: string, fallback: number, accepts: (value: number) => boolean, rule: string): number => {
    const value = optional(source[name]);
    if (value === undefined) return fallback;
    if (!/^\d+$/.test(value) || !accepts(Number(value))) {
      issues.push(`${name} must be ${rule}.`);
      return fallback;
    }
    return Number(value);
  };
  const intervalMs = read(
    "APPROVAL_SWEEP_INTERVAL_MS",
    APPROVAL_SWEEPER_DEFAULTS.intervalMs,
    (value) => value === 0 || (value >= 1_000 && value <= 60 * 60_000),
    "0 (off) or a whole number of milliseconds from 1000 to 3600000",
  );
  const stuckAfterMs = read(
    "TOOL_CALL_STUCK_AFTER_MS",
    APPROVAL_SWEEPER_DEFAULTS.stuckAfterMs,
    (value) => value >= MIN_TOOL_CALL_STUCK_AFTER_MS && value <= 24 * 60 * 60_000,
    `a whole number of milliseconds from ${MIN_TOOL_CALL_STUCK_AFTER_MS} to 86400000`,
  );
  return Object.freeze({ intervalMs, stuckAfterMs });
}

// ---- End of approval sweeper ---------------------------------------------------------------------

export const GITHUB_ENDPOINT_DEFAULTS = Object.freeze({
  // github.com: the authorize and token endpoints (/login/oauth/*) and the app's install page.
  webUrl: "https://github.com",
  apiUrl: GITHUB_API_BASE_URL,
});

/**
 * The GitHub App behind "Connect GitHub" (connections/github.ts). Users install it on the
 * repositories they pick and authorize it; the gateway keeps their user-to-server token.
 */
export interface GitHubAppConfig {
  /**
   * "real": github.com. "fake" (CONNECTOR_MODE=fake): Connect GitHub stores a demo connection
   * without any GitHub App or network call.
   */
  readonly mode: ConnectorMode;
  /** GITHUB_APP_ID: the numeric App ID. */
  readonly appId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** GITHUB_APP_SLUG: the app's URL name, for https://github.com/apps/<slug>/installations/new. */
  readonly slug: string;
  /** Must match one of the app's "Callback URL"s exactly. */
  readonly redirectUri: string;
  /** Overridable so tests (and staging) can point at a stand-in for GitHub. */
  readonly webUrl: string;
  readonly apiUrl: string;
}

export const SLACK_ENDPOINT_DEFAULTS = Object.freeze({
  authorizeUrl: "https://slack.com/oauth/v2/authorize",
  apiUrl: SLACK_API_URL,
});

/**
 * The Slack app (src/slack): per-tenant install through Slack OAuth v2, and the signing secret
 * that verifies requests Slack sends to /v1/slack/*.
 */
export interface SlackConfig {
  /**
   * "real": slack.com. "fake" (CONNECTOR_MODE=fake): an in-process stand-in workspace
   * (FakeSlackApi) that needs no Slack app and sends nothing anywhere.
   */
  readonly mode: ConnectorMode;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Verifies X-Slack-Signature. Always set in real mode; null in fake mode unless given. */
  readonly signingSecret: string | null;
  /** Must match a "Redirect URL" of the Slack app exactly. */
  readonly redirectUri: string;
  /** Overridable so tests (and staging) can point at a stand-in for Slack. */
  readonly authorizeUrl: string;
  readonly apiUrl: string;
}

export const APPROVAL_DEFAULTS = Object.freeze({ holdMs: 45_000, pollMs: 2_000, expiryMs: 15 * 60_000 });
/** Longest APPROVAL_HOLD_MS: MCP clients commonly time a request out after 60 seconds. */
export const MAX_APPROVAL_HOLD_MS = 55_000;

/** Holding an MCP call while a reviewer decides (src/approvals). */
export interface ApprovalsConfig {
  /** How long tools/call (and gatepoint_await_approval) waits for a decision before answering approval_pending. */
  readonly holdMs: number;
  /** While holding, how often the gateway re-reads the approval (the fallback when LISTEN is unavailable). */
  readonly pollMs: number;
  /** How long a reviewer has to decide; after that the approval can no longer be approved. */
  readonly expiryMs: number;
  /**
   * DATABASE_LISTEN_URL: a direct or session-mode Postgres URL for one dedicated LISTEN
   * connection that wakes held calls as soon as a reviewer decides. Prisma cannot LISTEN, and a
   * transaction-mode pooler (Supabase's port 6543, PgBouncer pool_mode=transaction) silently
   * drops notifications, so DATABASE_URL is not reused. Null: held calls poll every pollMs.
   */
  readonly listenUrl: string | null;
}

// ---- Approval cap ----------------------------------------------------------------------

export const APPROVAL_CAP_DEFAULTS = Object.freeze({ perAgent: 10, perTenant: 50 });
export const MAX_APPROVAL_CAP = 10_000;

/**
 * How many approvals may wait for a reviewer at once (pipeline/approvalCap.ts). An "Ask me" call
 * past either cap is denied (too_many_pending_approvals), never approved, so a looping or
 * prompt-injected agent cannot bury the approvals inbox (and Slack) in requests.
 */
export interface ApprovalCapConfig {
  /** APPROVAL_CAP_PER_AGENT: pending, unexpired approvals one agent may have in a tenant. */
  readonly perAgent: number;
  /** APPROVAL_CAP_PER_TENANT: pending, unexpired approvals across every agent of a tenant. */
  readonly perTenant: number;
}

// Unset or blank means the default; anything else must be a whole number in range.
const approvalCapValue = (fallback: number) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.coerce.number().int().min(1).max(MAX_APPROVAL_CAP).default(fallback),
  );

const approvalCapSchema = z.object({
  APPROVAL_CAP_PER_AGENT: approvalCapValue(APPROVAL_CAP_DEFAULTS.perAgent),
  APPROVAL_CAP_PER_TENANT: approvalCapValue(APPROVAL_CAP_DEFAULTS.perTenant),
});

function parseApprovalCap(source: NodeJS.ProcessEnv, issues: string[]): ApprovalCapConfig {
  const parsed = approvalCapSchema.safeParse(source);
  if (!parsed.success) {
    // One message per variable, however many checks it failed ("-1.5" fails int and min).
    for (const name of new Set(parsed.error.issues.map((issue) => String(issue.path[0])))) {
      issues.push(`${name} must be a whole number from 1 to ${MAX_APPROVAL_CAP}.`);
    }
    return APPROVAL_CAP_DEFAULTS;
  }
  return Object.freeze({
    perAgent: parsed.data.APPROVAL_CAP_PER_AGENT,
    perTenant: parsed.data.APPROVAL_CAP_PER_TENANT,
  });
}

// ---- End of approval cap ----------------------------------------------------------------

/** The MCP OAuth 2.1 authorization server (src/oauth). */
export interface OAuthServerConfig {
  /**
   * The gateway's public origin, as MCP clients reach it (PUBLIC_BASE_URL, no path and no
   * trailing slash). The issuer, the endpoints in the discovery documents and the /mcp
   * audience tokens are bound to are all built from it, so it must be the URL people paste.
   */
  readonly publicBaseUrl: string;
  /**
   * host:port pairs (OAUTH_CIMD_DEV_ALLOW_HOSTS) whose Client ID Metadata Documents may be
   * fetched over http and from a private address. For tests and local development only;
   * refused in production. Empty by default: documents must be https on a public address.
   */
  readonly cimdDevAllowHosts: readonly string[];
}

export interface Config {
  /** The validated raw variables, for code that reads a string directly. */
  readonly env: Readonly<Env>;
  readonly port: number;
  readonly corsOrigins: readonly string[];
  readonly corsCredentials: boolean;
  /** Value for app.set("trust proxy", ...). */
  readonly trustProxy: boolean | number | string;
  /**
   * Force the Secure attribute on portal cookies even when the request looks like plain
   * HTTP (e.g. TLS terminated by a proxy that TRUST_PROXY does not cover). HTTPS requests
   * always get Secure. Default false so local http dev works.
   */
  readonly cookieSecure: boolean;
  /**
   * Client IPs (as Express reports req.ip, so TRUST_PROXY applies) allowed to use
   * ROOT_ADMIN_TOKEN. Empty means no restriction.
   */
  readonly rootAdminAllowedIps: readonly string[];
  readonly rateLimits: Readonly<{ portalAuthPerMinute: number; oauthPerMinute: number }>;
  /** Per-agent limits on MCP tools/call (src/limits/rateLimit.ts), shared across instances. */
  readonly toolCallRateLimits: ToolCallRateLimitsConfig;
  /** Expiring undecided approvals and stuck calls (src/approvals/sweeper.ts). */
  readonly approvalSweeper: ApprovalSweeperConfig;
  /** How long graceful shutdown waits for in-flight requests before exiting 1. */
  readonly shutdownTimeoutMs: number;
  /**
   * How long the server keeps serving after SIGTERM, with /readyz answering 503, before
   * it stops accepting connections. 0 (the default) closes immediately; behind a load
   * balancer, set it to at least the readiness probe interval.
   */
  readonly shutdownDrainDelayMs: number;
  /**
   * The credential vault's key-encryption keys (VAULT_KEK_V<n>, base64, 32 bytes each).
   * New records use VAULT_KEK_CURRENT_VERSION (default 1). Required in production;
   * elsewhere the gateway starts without one and vault calls throw "not_configured".
   */
  readonly vault: VaultKeyring;
  /**
   * Google OAuth for user connections and "Sign in with Google", or null when not configured
   * (the routes answer 503; sign-in uses a fake identity instead with GOOGLE_SIGNIN_FAKE=true).
   */
  readonly google: GoogleOAuthConfig | null;
  /** What the connect providers on the generic OAuth 2.0 helper read besides their credentials. */
  readonly connectProviders: ConnectProvidersConfig;
  /**
   * GOOGLE_SIGNIN_FAKE=true: without a Google client, "Continue with Google" signs every visitor
   * in as one fixed demo user, without calling Google (tests, offline demos). Default false; a
   * configured Google client always wins.
   */
  readonly googleSignInFake: boolean;
  /**
   * SIGNUP_ALLOWED_EMAILS: the addresses and @domains that may create a new account (password
   * sign-up, or Sign in with Google for a Google account seen for the first time), or null when
   * unset or empty, so anyone may. Existing accounts sign in whether or not they are listed.
   */
  readonly signupAllowList: SignupAllowList | null;
  /**
   * The web UI's base URL (no trailing slash), where the OAuth callback sends the browser
   * back to. WEB_APP_URL, or the first CORS origin when unset.
   */
  readonly webAppUrl: string;
  readonly connectors: ConnectorsConfig;
  readonly oauth: OAuthServerConfig;
  /** The Slack app, or null when not configured (real mode without SLACK_* set). */
  readonly slack: SlackConfig | null;
  /** The GitHub App for Connect GitHub, or null when not configured (real mode without GITHUB_APP_* set). */
  readonly github: GitHubAppConfig | null;
  readonly approvals: ApprovalsConfig;
  /**
   * The gateway CA key (GW_CA_ED25519_PRIVATE_B64, and GW_CA_ED25519_PUBLIC_B64 when set, which
   * must match), which signs decision-log checkpoints; null when unset (those routes answer 503).
   */
  readonly caSigningKey: Ed25519SigningKey | null; // gitleaks:allow (a type, not a secret)
  /** Approval cap: how many approvals may be pending at once, per agent and per tenant. */
  readonly approvalCap: ApprovalCapConfig;
  readonly demo: DemoConfig;
  /** Where the Supabase connector reaches Supabase, and how much of a query's answer it returns. */
  readonly supabase: SupabaseConfig;
}

/** Thrown when the environment is invalid; `issues` has one entry per problem. */
export class ConfigError extends Error {
  constructor(public readonly issues: readonly string[]) {
    super(
      [
        `Invalid gateway configuration (${issues.length} problem${issues.length === 1 ? "" : "s"}):`,
        ...issues.map((issue) => `  - ${issue}`),
        "Set these in gateway/.env (see gateway/.env.example) or in the environment.",
      ].join("\n"),
    );
    this.name = "ConfigError";
  }
}

const KEK_VARIABLE = /^VAULT_KEK_V([1-9][0-9]*)$/;
export const KEK_GENERATE_COMMAND = "openssl rand -base64 32";

/** A KEK: exactly 32 bytes in canonical standard base64 (44 characters ending in "="). */
const kekSchema = z.string().transform((value, ctx) => {
  const trimmed = value.trim();
  const key = /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) ? Buffer.from(trimmed, "base64") : undefined;
  if (!key || key.length !== VAULT_KEY_BYTES || key.toString("base64") !== trimmed) {
    ctx.addIssue({ code: z.ZodIssueCode.custom });
    return z.NEVER;
  }
  return key;
});

const kekVersionSchema = z
  .string()
  .trim()
  .regex(/^[1-9][0-9]*$/)
  .transform(Number);

/**
 * Reads VAULT_KEK_CURRENT_VERSION and every VAULT_KEK_V<n> from `source`. Pushes one issue
 * per problem; issues name the variable but never include its value.
 */
function parseVaultKeyring(source: NodeJS.ProcessEnv, issues: string[]): VaultKeyring {
  let currentVersion = 1;
  const rawVersion = source.VAULT_KEK_CURRENT_VERSION;
  const versionSet = rawVersion !== undefined && rawVersion.trim() !== "";
  if (versionSet) {
    const parsed = kekVersionSchema.safeParse(rawVersion);
    if (parsed.success) {
      currentVersion = parsed.data;
    } else {
      issues.push("VAULT_KEK_CURRENT_VERSION must be a positive integer.");
    }
  }

  const keys = new Map<number, Buffer>();
  const invalidVersions = new Set<number>();
  for (const [name, value] of Object.entries(source)) {
    const match = KEK_VARIABLE.exec(name);
    // An empty value (as in .env.example) counts as unset.
    if (!match || value === undefined || value.trim() === "") {
      continue;
    }
    const parsed = kekSchema.safeParse(value);
    if (parsed.success) {
      keys.set(Number(match[1]), parsed.data);
    } else {
      invalidVersions.add(Number(match[1]));
      issues.push(
        `${name} must be ${VAULT_KEY_BYTES} bytes, base64-encoded (generate one with: ${KEK_GENERATE_COMMAND}).`,
      );
    }
  }

  const currentName = `VAULT_KEK_V${currentVersion}`;
  // A current KEK that is set but invalid was reported above.
  if (!keys.has(currentVersion) && !invalidVersions.has(currentVersion)) {
    if (source.NODE_ENV === "production") {
      // Nothing about the vault set at all: the gateway would have generated a key into a mounted data
      // directory (lib/bootstrapSecrets.ts), so there is none.
      const dataDirHint =
        versionSet || keys.size > 0 || invalidVersions.size > 0
          ? ""
          : " Mount a volume at /data (or set GATEPOINT_DATA_DIR to a directory) and the gateway generates one into secrets.json there on first start, or set it yourself.";
      issues.push(
        `${currentName} is required in production: the credential vault encrypts stored credentials with it.${dataDirHint} (Generate one with: ${KEK_GENERATE_COMMAND}.)`,
      );
    } else if (versionSet) {
      issues.push(`VAULT_KEK_CURRENT_VERSION is ${currentVersion}, but ${currentName} is not set.`);
    }
  }

  return new VaultKeyring(currentVersion, keys);
}

function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** An absolute http(s) URL; https only in production. Returns it without a trailing slash. */
function parseHttpUrl(name: string, value: string, production: boolean, issues: string[]): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    issues.push(`${name} must be an absolute URL.`);
    return value;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    issues.push(`${name} must be an http or https URL.`);
  } else if (production && url.protocol !== "https:") {
    issues.push(`${name} must use https in production.`);
  }
  return value.replace(/\/+$/, "");
}

/**
 * The client id and secret of the providers read through providers/credentials.ts rather than parsed
 * here. Like Google's, they are set together or not at all: one alone would make the environment own
 * the provider (so the dashboard's values are ignored) with half a client, which is never configured.
 */
const PROVIDER_VARIABLE_PAIRS = [
  ["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"],
  ["NOTION_CLIENT_ID", "NOTION_CLIENT_SECRET"],
  ["LINEAR_CLIENT_ID", "LINEAR_CLIENT_SECRET"],
  ["HUBSPOT_CLIENT_ID", "HUBSPOT_CLIENT_SECRET"],
  ["ATLASSIAN_CLIENT_ID", "ATLASSIAN_CLIENT_SECRET"],
  ["DROPBOX_APP_KEY", "DROPBOX_APP_SECRET"],
  ["SUPABASE_CLIENT_ID", "SUPABASE_CLIENT_SECRET"],
] as const;

function checkProviderVariablePairs(source: NodeJS.ProcessEnv, issues: string[]): void {
  for (const [id, secret] of PROVIDER_VARIABLE_PAIRS) {
    if (Boolean(optional(source[id])) !== Boolean(optional(source[secret]))) {
      issues.push(`${id} and ${secret} must be set together (or both left unset).`);
    }
  }
}

/**
 * Reads the GOOGLE_* variables. Unset (or empty) client id and secret mean "not configured";
 * setting only one of them is an error. Endpoint overrides must be https in production.
 */
function parseGoogleOAuth(
  source: NodeJS.ProcessEnv,
  publicBaseUrl: string,
  issues: string[],
): GoogleOAuthConfig | null {
  const clientId = optional(source.GOOGLE_CLIENT_ID);
  const clientSecret = optional(source.GOOGLE_CLIENT_SECRET);
  const production = source.NODE_ENV === "production";

  if (!clientId && !clientSecret) {
    return null;
  }
  if (!clientId || !clientSecret) {
    issues.push("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together (or both left unset).");
    return null;
  }

  const url = (name: string, fallback: string) =>
    parseHttpUrl(name, optional(source[name]) ?? fallback, production, issues);

  // The redirect URIs are compared byte for byte by Google, so they are kept as given.
  const callbacks = providerCallbackUrls("google", source, publicBaseUrl);
  const redirectUri = callbacks[GOOGLE_CALLBACK_PATH];
  parseHttpUrl("GOOGLE_REDIRECT_URI", redirectUri, false, issues);
  const signInRedirectUri = callbacks[GOOGLE_SIGNIN_CALLBACK_PATH];
  parseHttpUrl("GOOGLE_SIGNIN_REDIRECT_URI", signInRedirectUri, false, issues);

  return Object.freeze({
    clientId,
    clientSecret,
    // Keeps the secret out of JSON.stringify(config) and anything that logs the config.
    toJSON() {
      return { ...this, clientSecret: "[REDACTED]" };
    },
    redirectUri,
    signInRedirectUri,
    authUrl: url("GOOGLE_AUTH_URL", GOOGLE_ENDPOINT_DEFAULTS.authUrl),
    tokenUrl: url("GOOGLE_TOKEN_URL", GOOGLE_ENDPOINT_DEFAULTS.tokenUrl),
    revokeUrl: url("GOOGLE_REVOKE_URL", GOOGLE_ENDPOINT_DEFAULTS.revokeUrl),
    jwksUrl: url("GOOGLE_JWKS_URL", GOOGLE_ENDPOINT_DEFAULTS.jwksUrl),
  });
}

export const DROPBOX_ENDPOINT_DEFAULTS = Object.freeze({
  authUrl: "https://www.dropbox.com/oauth2/authorize",
  tokenUrl: `${DROPBOX_API_BASE_URL}/oauth2/token`,
  apiUrl: DROPBOX_API_BASE_URL,
});

/** Providers whose connect callback <PROVIDER>_REDIRECT_URI can override. */
export const REDIRECT_OVERRIDE_PROVIDERS = ["atlassian", "hubspot", "linear", "microsoft", "notion"] as const;
export type RedirectOverrideProvider = (typeof REDIRECT_OVERRIDE_PROVIDERS)[number];

export interface ConnectProvidersConfig {
  /**
   * <PROVIDER>_REDIRECT_URI, when set: the callback registered with the provider, kept as given
   * (providers compare it byte for byte). Unset, the provider uses PUBLIC_BASE_URL + its path.
   */
  readonly redirectUris: Readonly<Partial<Record<RedirectOverrideProvider, string>>>;
  /** MICROSOFT_TENANT: "common" (default), "organizations", "consumers", or a tenant id or domain. */
  readonly microsoftTenant: string;
  /** Dropbox's endpoints; DROPBOX_{AUTH,TOKEN,API}_URL point them at a stand-in (tests). */
  readonly dropbox: Readonly<{ authUrl: string; tokenUrl: string; apiUrl: string }>;
}

function parseConnectProviders(source: NodeJS.ProcessEnv, issues: string[]): ConnectProvidersConfig {
  const production = source.NODE_ENV === "production";
  const redirectUris: Partial<Record<RedirectOverrideProvider, string>> = {};
  for (const provider of REDIRECT_OVERRIDE_PROVIDERS) {
    const name = `${provider.toUpperCase()}_REDIRECT_URI`;
    const value = optional(source[name]);
    if (value === undefined) continue;
    parseHttpUrl(name, value, false, issues);
    redirectUris[provider] = value;
  }
  const url = (name: string, fallback: string) =>
    parseHttpUrl(name, optional(source[name]) ?? fallback, production, issues);
  return Object.freeze({
    redirectUris: Object.freeze(redirectUris),
    microsoftTenant: optional(source.MICROSOFT_TENANT) ?? "common",
    dropbox: Object.freeze({
      authUrl: url("DROPBOX_AUTH_URL", DROPBOX_ENDPOINT_DEFAULTS.authUrl),
      tokenUrl: url("DROPBOX_TOKEN_URL", DROPBOX_ENDPOINT_DEFAULTS.tokenUrl),
      apiUrl: url("DROPBOX_API_URL", DROPBOX_ENDPOINT_DEFAULTS.apiUrl),
    }),
  });
}

/** The origin of an absolute URL; for an invalid one (already reported), the value itself. */
function originOf(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return value;
  }
}

const slackEnvSchema = z.object({
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  SLACK_SIGNING_SECRET: z.string().optional(),
  SLACK_REDIRECT_URI: z.string().optional(),
  SLACK_AUTHORIZE_URL: z.string().optional(),
  SLACK_API_URL: z.string().optional(),
});

/**
 * Reads the SLACK_* variables. In real mode, unset (or empty) client id, client secret and
 * signing secret mean "not configured", and setting only some of them is an error. In fake mode
 * Slack is always available: the client id and secret default to placeholders the fake accepts.
 * The redirect URI defaults to <PUBLIC_BASE_URL>/v1/dashboard/slack/callback.
 */
function parseSlack(
  source: NodeJS.ProcessEnv,
  mode: ConnectorMode,
  publicBaseUrl: string,
  issues: string[],
): SlackConfig | null {
  const parsed = slackEnvSchema.safeParse(source);
  if (!parsed.success) {
    issues.push("SLACK_* variables must be strings.");
    return null;
  }
  const vars = parsed.data;
  const clientId = optional(vars.SLACK_CLIENT_ID);
  const clientSecret = optional(vars.SLACK_CLIENT_SECRET);
  const signingSecret = optional(vars.SLACK_SIGNING_SECRET);
  const production = source.NODE_ENV === "production";

  if (mode === "real") {
    const set = [clientId, clientSecret, signingSecret].filter(Boolean).length;
    if (set === 0) {
      return null;
    }
    if (set !== 3) {
      issues.push(
        "SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and SLACK_SIGNING_SECRET must be set together (or all left unset).",
      );
      return null;
    }
  }

  const url = (name: keyof typeof vars, fallback: string) =>
    parseHttpUrl(name, optional(vars[name]) ?? fallback, production, issues);

  // Slack compares the redirect URI byte for byte, so it is kept as given.
  const redirectUri = providerCallbackUrls("slack", vars, publicBaseUrl)[SLACK_CALLBACK_PATH];
  parseHttpUrl("SLACK_REDIRECT_URI", redirectUri, false, issues);

  return Object.freeze({
    mode,
    clientId: clientId ?? "fake-slack-client-id",
    clientSecret: clientSecret ?? "fake-slack-client-secret",
    signingSecret: signingSecret ?? null,
    // Keeps the secrets out of JSON.stringify(config) and anything that logs the config.
    toJSON() {
      return { ...this, clientSecret: "[REDACTED]", signingSecret: this.signingSecret ? "[REDACTED]" : null };
    },
    redirectUri,
    authorizeUrl: url("SLACK_AUTHORIZE_URL", SLACK_ENDPOINT_DEFAULTS.authorizeUrl),
    apiUrl: url("SLACK_API_URL", SLACK_ENDPOINT_DEFAULTS.apiUrl),
  });
}

const githubEnvSchema = z.object({
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_CLIENT_ID: z.string().optional(),
  GITHUB_APP_CLIENT_SECRET: z.string().optional(),
  GITHUB_APP_SLUG: z.string().optional(),
  GITHUB_REDIRECT_URI: z.string().optional(),
  GITHUB_WEB_URL: z.string().optional(),
  GITHUB_API_URL: z.string().optional(),
});

/**
 * Reads the GITHUB_* variables. In real mode, unset (or empty) GITHUB_APP_ID, _CLIENT_ID,
 * _CLIENT_SECRET and _SLUG mean "not configured", and setting only some of them is an error. In
 * fake mode GitHub is always available with placeholders (no GitHub App is contacted). The redirect
 * URI defaults to <PUBLIC_BASE_URL>/v1/connections/github/callback.
 */
function parseGitHubApp(
  source: NodeJS.ProcessEnv,
  mode: ConnectorMode,
  publicBaseUrl: string,
  issues: string[],
): GitHubAppConfig | null {
  const parsed = githubEnvSchema.safeParse(source);
  if (!parsed.success) {
    issues.push("GITHUB_* variables must be strings.");
    return null;
  }
  const vars = parsed.data;
  const appId = optional(vars.GITHUB_APP_ID);
  const clientId = optional(vars.GITHUB_APP_CLIENT_ID);
  const clientSecret = optional(vars.GITHUB_APP_CLIENT_SECRET);
  const slug = optional(vars.GITHUB_APP_SLUG);
  const production = source.NODE_ENV === "production";

  if (mode === "real") {
    const set = [appId, clientId, clientSecret, slug].filter(Boolean).length;
    if (set === 0) {
      return null;
    }
    if (set !== 4) {
      issues.push(
        "GITHUB_APP_ID, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET and GITHUB_APP_SLUG must be set together (or all left unset).",
      );
      return null;
    }
  }
  if (appId && !/^\d+$/.test(appId)) {
    issues.push("GITHUB_APP_ID must be the app's numeric App ID.");
  }
  if (slug && !/^[a-z0-9][a-z0-9-]{0,99}$/i.test(slug)) {
    issues.push("GITHUB_APP_SLUG must be the app's URL name (letters, digits and dashes).");
  }

  const url = (name: keyof typeof vars, fallback: string) =>
    parseHttpUrl(name, optional(vars[name]) ?? fallback, production, issues);

  // GitHub compares the redirect URI with the app's callback URLs, so it is kept as given.
  const redirectUri = providerCallbackUrls("github", vars, publicBaseUrl)[GITHUB_CALLBACK_PATH];
  parseHttpUrl("GITHUB_REDIRECT_URI", redirectUri, false, issues);

  return Object.freeze({
    mode,
    appId: appId ?? "0",
    clientId: clientId ?? "fake-github-client-id",
    clientSecret: clientSecret ?? "fake-github-client-secret",
    // Keeps the secret out of JSON.stringify(config) and anything that logs the config.
    toJSON() {
      return { ...this, clientSecret: "[REDACTED]" };
    },
    slug: slug ?? "gatepoint-demo",
    redirectUri,
    webUrl: url("GITHUB_WEB_URL", GITHUB_ENDPOINT_DEFAULTS.webUrl),
    apiUrl: url("GITHUB_API_URL", GITHUB_ENDPOINT_DEFAULTS.apiUrl),
  });
}

/** The providers whose credentials can be set in the dashboard as well as in the environment. */
export type CredentialProviderId = "google" | "github" | "slack";

/**
 * The variables that replace a provider's default callback URL, by callback path. A callback with no
 * variable here is always <PUBLIC_BASE_URL><path>.
 */
export const CALLBACK_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  google: Object.freeze({
    [GOOGLE_CALLBACK_PATH]: "GOOGLE_REDIRECT_URI",
    [GOOGLE_SIGNIN_CALLBACK_PATH]: "GOOGLE_SIGNIN_REDIRECT_URI",
  }),
  github: Object.freeze({ [GITHUB_CALLBACK_PATH]: "GITHUB_REDIRECT_URI" }),
  slack: Object.freeze({ [SLACK_CALLBACK_PATH]: "SLACK_REDIRECT_URI" }),
});

/** The callback paths whose URL the gateway builds itself, for providers that have no setup spec here. */
const CALLBACK_PATHS: Readonly<Record<string, readonly string[]>> = {
  google: [GOOGLE_CALLBACK_PATH, GOOGLE_SIGNIN_CALLBACK_PATH],
  github: [GITHUB_CALLBACK_PATH],
  slack: [SLACK_CALLBACK_PATH],
};

/**
 * The callback (redirect) URLs a provider's OAuth flows send, by callback path: the one place they
 * are worked out, used both by the flows (through the provider's config) and by Gateway setup, so the
 * URLs an admin is told to register are exactly the ones the provider will be sent.
 *
 * Each is <PUBLIC_BASE_URL><path> unless its override variable (CALLBACK_OVERRIDES) is set, which is
 * then used as given (providers compare redirect URIs byte for byte). Google's sign-in callback
 * without its own override goes on the host of the connect callback, so the two always share the
 * browser's session cookies. `paths` adds paths of the provider's setup spec that have no override.
 */
export function providerCallbackUrls(
  id: string,
  source: NodeJS.ProcessEnv,
  publicBaseUrl: string,
  paths: readonly string[] = [],
): Record<string, string> {
  const overrides = Object.prototype.hasOwnProperty.call(CALLBACK_OVERRIDES, id) ? CALLBACK_OVERRIDES[id] : {};
  const own = Object.prototype.hasOwnProperty.call(CALLBACK_PATHS, id) ? CALLBACK_PATHS[id] : [];
  const urls: Record<string, string> = {};
  for (const path of [...own, ...paths]) {
    if (urls[path]) continue;
    const name = overrides[path];
    const override = name ? optional(source[name]) : undefined;
    if (override) urls[path] = override;
    else if (id === "google" && path === GOOGLE_SIGNIN_CALLBACK_PATH && urls[GOOGLE_CALLBACK_PATH]) {
      urls[path] = `${originOf(urls[GOOGLE_CALLBACK_PATH])}${path}`;
    } else urls[path] = `${publicBaseUrl}${path}`;
  }
  return urls;
}

const hostnameOf = (value: string): string | null => {
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
};

const isLocalHostname = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]" ||
  hostname === "::1";

/** The variables that move a connect callback; Google's sign-in callback follows its connect one. */
const CONNECT_CALLBACK_OVERRIDES = ["GOOGLE_REDIRECT_URI", "GITHUB_REDIRECT_URI", "SLACK_REDIRECT_URI"] as const;

/**
 * A warning for boot in the one setup that moving callbacks off localhost breaks: PUBLIC_BASE_URL is a
 * public host (a tunnel for MCP clients) while the web UI is used on localhost, so the browser's
 * Gatepoint session is on localhost and a callback on the public host cannot see it. Until callbacks
 * followed PUBLIC_BASE_URL, Google's defaulted to localhost. Two public hosts (a web UI and an API on
 * their own domains) are a deployment choice the gateway cannot judge, so they get no warning. Null
 * when there is nothing to say, or every connect callback is overridden.
 */
export function callbackHostWarning(
  source: NodeJS.ProcessEnv,
  publicBaseUrl: string,
  webAppUrl: string,
): string | null {
  const web = hostnameOf(webAppUrl);
  const callbacks = hostnameOf(publicBaseUrl);
  if (!web || !callbacks || !isLocalHostname(web) || isLocalHostname(callbacks)) return null;
  const following = CONNECT_CALLBACK_OVERRIDES.filter((name) => !optional(source[name]));
  if (!following.length) return null;
  return (
    `Provider callbacks go to PUBLIC_BASE_URL (${callbacks}), but the web UI is on ${web}: Connect account and ` +
    `Sign in with Google need the browser's Gatepoint session, which is on ${web}. Open the web UI through ` +
    `${callbacks}, or set ${following.join(", ")} (for the providers you use) to callback URLs on ${web}.`
  );
}

/**
 * A provider's config built from credentials given by their environment variable names (the
 * dashboard's values, providers/credentials.ts), with every other setting (redirect URIs, endpoint
 * overrides) read from `source` as at boot. The same parser as the environment's, so dashboard values
 * are held to the same rules. Always real mode: in CONNECTOR_MODE=fake the environment's placeholders
 * are used and the dashboard is never read. Callbacks follow PUBLIC_BASE_URL, as for the environment
 * (providerCallbackUrls).
 */
export function providerConfigFromCredentials<K extends CredentialProviderId>(
  id: K,
  credentials: Readonly<Record<string, string>>,
  base: Pick<Config, "oauth">,
  source: NodeJS.ProcessEnv = process.env,
): { config: Config[K]; issues: string[] } {
  const issues: string[] = [];
  const merged: NodeJS.ProcessEnv = { ...source, ...credentials };
  const publicBaseUrl = base.oauth.publicBaseUrl;
  let config: Config[CredentialProviderId];
  if (id === "google") {
    config = parseGoogleOAuth(merged, publicBaseUrl, issues);
  } else if (id === "github") {
    config = parseGitHubApp(merged, "real", publicBaseUrl, issues);
  } else {
    config = parseSlack(merged, "real", publicBaseUrl, issues);
  }
  return { config: (issues.length ? null : config) as Config[K], issues };
}

export const SUPABASE_DEFAULTS = Object.freeze({
  apiUrl: "https://api.supabase.com",
  maxRows: 1_000,
  maxResultBytes: 1_048_576,
  maxResponseBytes: 16_777_216,
  timeoutMs: 30_000,
});

/** The Supabase Management API's address, and the limits on what one query returns. */
export interface SupabaseConfig {
  /** SUPABASE_API_URL: the Management API (OAuth endpoints are under it at /v1/oauth). */
  readonly apiUrl: string;
  /** SUPABASE_MAX_ROWS: the most rows run_query returns (1 to 100000). */
  readonly maxRows: number;
  /** SUPABASE_MAX_RESULT_BYTES: the most bytes of rows, as JSON, run_query returns. */
  readonly maxResultBytes: number;
  /** SUPABASE_MAX_RESPONSE_BYTES: the most bytes read from one Supabase answer before it is refused. */
  readonly maxResponseBytes: number;
  /** SUPABASE_TIMEOUT_MS: how long one Supabase request may take. */
  readonly timeoutMs: number;
}

/** Reads SUPABASE_API_URL (https only in production) and the SUPABASE_* limits. */
function parseSupabase(source: NodeJS.ProcessEnv, issues: string[]): SupabaseConfig {
  const whole = (name: string, fallback: number, max: number): number => {
    const value = optional(source[name]);
    if (value === undefined) return fallback;
    const number = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || number > max) {
      issues.push(`${name} must be a whole number from 1 to ${max}.`);
      return fallback;
    }
    return number;
  };
  const apiUrl = parseHttpUrl(
    "SUPABASE_API_URL",
    optional(source.SUPABASE_API_URL) ?? SUPABASE_DEFAULTS.apiUrl,
    source.NODE_ENV === "production",
    issues,
  );
  const maxResultBytes = whole("SUPABASE_MAX_RESULT_BYTES", SUPABASE_DEFAULTS.maxResultBytes, 67_108_864);
  // An answer is held a few times over while it is decoded and parsed, so the ceiling stays low.
  const maxResponseBytes = whole("SUPABASE_MAX_RESPONSE_BYTES", SUPABASE_DEFAULTS.maxResponseBytes, 67_108_864);
  if (maxResponseBytes < maxResultBytes) {
    issues.push("SUPABASE_MAX_RESPONSE_BYTES must be at least SUPABASE_MAX_RESULT_BYTES.");
  }
  return Object.freeze({
    apiUrl,
    maxRows: whole("SUPABASE_MAX_ROWS", SUPABASE_DEFAULTS.maxRows, 100_000),
    maxResultBytes,
    maxResponseBytes,
    timeoutMs: whole("SUPABASE_TIMEOUT_MS", SUPABASE_DEFAULTS.timeoutMs, 300_000),
  });
}

/** Reads CONNECTOR_MODE (default "real") and GMAIL_API_URL (https only in production). */
function parseConnectors(source: NodeJS.ProcessEnv, issues: string[]): ConnectorsConfig {
  const rawMode = optional(source.CONNECTOR_MODE)?.toLowerCase() ?? "real";
  const mode = (CONNECTOR_MODES as readonly string[]).includes(rawMode) ? (rawMode as ConnectorMode) : undefined;
  if (!mode) {
    issues.push(`CONNECTOR_MODE must be one of ${CONNECTOR_MODES.join(", ")}.`);
  }
  const gmailApiUrl = parseHttpUrl(
    "GMAIL_API_URL",
    optional(source.GMAIL_API_URL) ?? DEFAULT_GMAIL_API_URL,
    source.NODE_ENV === "production",
    issues,
  );
  return Object.freeze({ mode: mode ?? "real", gmailApiUrl });
}

/**
 * Reads DEMO_MODE (default false). The demo gives every visitor the simulated mailbox, so it
 * refuses real connectors; and every visitor must get a workspace of their own, so it refuses
 * GOOGLE_SIGNIN_FAKE, which signs everyone in as one shared user.
 */
function parseDemo(
  source: NodeJS.ProcessEnv,
  connectors: ConnectorsConfig,
  googleSignInFake: boolean,
  issues: string[],
): DemoConfig {
  const value = optional(source.DEMO_MODE)?.toLowerCase();
  if (value !== undefined && value !== "true" && value !== "false") {
    issues.push("DEMO_MODE must be true or false.");
    return Object.freeze({ enabled: false });
  }
  const enabled = value === "true";
  if (enabled && connectors.mode !== "fake") {
    issues.push(
      "DEMO_MODE=true needs CONNECTOR_MODE=fake: demo workspaces get the simulated mailbox, never a real Gmail account.",
    );
  }
  if (enabled && googleSignInFake) {
    issues.push("DEMO_MODE=true refuses GOOGLE_SIGNIN_FAKE=true: it signs every visitor in as one shared user.");
  }
  return Object.freeze({ enabled });
}

/** Reads APPROVAL_HOLD_MS, APPROVAL_POLL_MS, APPROVAL_EXPIRY_MS and DATABASE_LISTEN_URL. */
function parseApprovals(source: NodeJS.ProcessEnv, issues: string[]): ApprovalsConfig {
  const milliseconds = (name: string, fallback: number, minimum: number, maximum: number): number => {
    const value = optional(source[name]);
    if (value === undefined) return fallback;
    if (!/^\d+$/.test(value) || Number(value) < minimum || Number(value) > maximum) {
      issues.push(`${name} must be a whole number of milliseconds from ${minimum} to ${maximum}.`);
      return fallback;
    }
    return Number(value);
  };
  const holdMs = milliseconds("APPROVAL_HOLD_MS", APPROVAL_DEFAULTS.holdMs, 0, MAX_APPROVAL_HOLD_MS);
  const pollMs = milliseconds("APPROVAL_POLL_MS", APPROVAL_DEFAULTS.pollMs, 50, 60_000);
  const expiryMs = milliseconds("APPROVAL_EXPIRY_MS", APPROVAL_DEFAULTS.expiryMs, 1_000, 7 * 24 * 60 * 60_000);

  const listenUrl = optional(source.DATABASE_LISTEN_URL) ?? null;
  if (listenUrl !== null && !/^postgres(ql)?:\/\//.test(listenUrl)) {
    issues.push("DATABASE_LISTEN_URL must be a postgresql:// URL.");
  }
  return Object.freeze({ holdMs, pollMs, expiryMs, listenUrl });
}

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Reads PUBLIC_BASE_URL (default http://localhost:<PORT>; required in production) and
 * OAUTH_CIMD_DEV_ALLOW_HOSTS. The base URL must be an origin: https, or http on a loopback
 * host (local development, including the docker compose stack, which runs with
 * NODE_ENV=production); the OAuth discovery documents refuse anything else.
 */
function parseOAuthServer(source: NodeJS.ProcessEnv, port: number, issues: string[]): OAuthServerConfig {
  const production = source.NODE_ENV === "production";
  const raw = optional(source.PUBLIC_BASE_URL);
  let publicBaseUrl = `http://localhost:${port}`;

  if (!raw) {
    if (production) {
      issues.push("PUBLIC_BASE_URL is required in production: MCP clients connect to <PUBLIC_BASE_URL>/mcp.");
    }
  } else {
    let url: URL | undefined;
    try {
      url = new URL(raw);
    } catch {
      issues.push("PUBLIC_BASE_URL must be an absolute URL.");
    }
    if (url) {
      if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
        issues.push(
          "PUBLIC_BASE_URL must be an origin (scheme, host and port only), e.g. https://gatepoint.example.com.",
        );
      } else if (url.protocol === "https:") {
        publicBaseUrl = url.origin;
      } else if (url.protocol === "http:" && LOOPBACK_HOSTNAMES.has(url.hostname)) {
        publicBaseUrl = url.origin;
      } else {
        issues.push("PUBLIC_BASE_URL must use https (http is accepted only for localhost, 127.0.0.1 and [::1]).");
      }
    }
  }

  const cimdDevAllowHosts = (optional(source.OAUTH_CIMD_DEV_ALLOW_HOSTS) ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  if (cimdDevAllowHosts.length > 0 && production) {
    issues.push("OAUTH_CIMD_DEV_ALLOW_HOSTS must not be set in production.");
  }
  for (const host of cimdDevAllowHosts) {
    if (!/^[a-z0-9.-]+:[0-9]{1,5}$|^\[[0-9a-f:]+\]:[0-9]{1,5}$/.test(host)) {
      issues.push(`OAUTH_CIMD_DEV_ALLOW_HOSTS entries must be host:port (got "${host}").`);
    }
  }

  return Object.freeze({ publicBaseUrl, cimdDevAllowHosts: Object.freeze(cimdDevAllowHosts) });
}

function describeZodIssue(issue: z.ZodIssue): string {
  const name = issue.path.join(".");
  // A variable that is not set at all fails the string type check before min(1)
  // runs, and zod's message for that is just "Required".
  if (issue.code === "invalid_type" && issue.received === "undefined") {
    return `${name} is required but not set`;
  }
  return issue.message.startsWith(name) ? issue.message : `${name}: ${issue.message}`;
}

/**
 * Validates `source` and builds the config. Collects every problem before throwing,
 * so one failed start lists all variables that need fixing, not just the first.
 * Pure: does not read .env files or cache anything (see getConfig).
 */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const issues: string[] = [];

  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    issues.push(...parsed.error.issues.map(describeZodIssue));
  }

  // The derived values below parse the optional variables, which are strings or
  // undefined whether or not the required ones passed, so they are checked even
  // when the schema failed.
  const raw = source as Partial<Record<keyof Env, string>>;

  function derive<T>(fn: () => T, fallback: T): T {
    try {
      return fn();
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
      return fallback;
    }
  }

  const port = derive(() => {
    const value = raw.PORT ? Number(raw.PORT) : DEFAULT_PORT;
    if (Number.isNaN(value)) {
      throw new Error("PORT must be a number");
    }
    return value;
  }, DEFAULT_PORT);

  const corsOrigins = derive(() => parseCorsOrigins(raw.CORS_ORIGINS, { credentials: CORS_CREDENTIALS }), []);

  const rateLimits = {
    portalAuthPerMinute: derive(
      () => parsePositiveInt(raw.RATE_LIMIT_PORTAL_AUTH_PER_MIN, "RATE_LIMIT_PORTAL_AUTH_PER_MIN", 10),
      10,
    ),
    oauthPerMinute: derive(() => parsePositiveInt(raw.RATE_LIMIT_OAUTH_PER_MIN, "RATE_LIMIT_OAUTH_PER_MIN", 60), 60),
  };

  const toolCallRateLimits = parseToolCallRateLimits(source, issues);

  const approvalSweeper = parseApprovalSweeper(source, issues);

  const shutdownTimeoutMs = derive(
    () => parsePositiveInt(raw.SHUTDOWN_TIMEOUT_MS, "SHUTDOWN_TIMEOUT_MS", DEFAULT_SHUTDOWN_TIMEOUT_MS),
    DEFAULT_SHUTDOWN_TIMEOUT_MS,
  );

  const shutdownDrainDelayMs = derive(() => {
    const value = raw.SHUTDOWN_DRAIN_DELAY_MS?.trim();
    if (!value) {
      return 0;
    }
    // Unlike the limits above, 0 is valid here: it means "close immediately".
    if (!/^\d+$/.test(value)) {
      throw new Error("SHUTDOWN_DRAIN_DELAY_MS must be a non-negative integer.");
    }
    return Number(value);
  }, 0);

  const vault = parseVaultKeyring(source, issues);

  const connectProviders = parseConnectProviders(source, issues);
  checkProviderVariablePairs(source, issues);

  const googleSignInFake = (() => {
    const value = optional(raw.GOOGLE_SIGNIN_FAKE)?.toLowerCase();
    if (value === undefined || value === "false") return false;
    if (value === "true") return true;
    issues.push("GOOGLE_SIGNIN_FAKE must be true or false.");
    return false;
  })();

  const signupAllowList = parseSignupAllowList(raw.SIGNUP_ALLOWED_EMAILS, issues);

  const connectors = parseConnectors(source, issues);

  const oauth = parseOAuthServer(source, port, issues);

  const google = parseGoogleOAuth(source, oauth.publicBaseUrl, issues);

  const demo = parseDemo(source, connectors, googleSignInFake, issues);

  const slack = parseSlack(source, connectors.mode, oauth.publicBaseUrl, issues);

  const github = parseGitHubApp(source, connectors.mode, oauth.publicBaseUrl, issues);

  const approvals = parseApprovals(source, issues);

  const caSigningKey = derive(
    () => parseEd25519SigningKey(source.GW_CA_ED25519_PRIVATE_B64, source.GW_CA_ED25519_PUBLIC_B64),
    null,
  );
  const approvalCap = parseApprovalCap(source, issues);

  const supabase = parseSupabase(source, issues);

  const webAppUrl = (() => {
    const value = optional(raw.WEB_APP_URL);
    if (value) {
      return parseHttpUrl("WEB_APP_URL", value, false, issues);
    }
    return corsOrigins[0] ?? "http://localhost:5173";
  })();

  if (!parsed.success || issues.length > 0) {
    throw new ConfigError(issues);
  }

  return Object.freeze({
    env: Object.freeze(parsed.data),
    port,
    corsOrigins: Object.freeze(corsOrigins),
    corsCredentials: CORS_CREDENTIALS,
    trustProxy: parseTrustProxy(raw.TRUST_PROXY),
    cookieSecure: raw.COOKIE_SECURE?.trim().toLowerCase() === "true",
    rootAdminAllowedIps: Object.freeze(parseAllowedIps(raw.ROOT_ADMIN_ALLOWED_IPS)),
    rateLimits: Object.freeze(rateLimits),
    toolCallRateLimits,
    approvalSweeper,
    shutdownTimeoutMs,
    shutdownDrainDelayMs,
    vault,
    google,
    connectProviders,
    googleSignInFake,
    signupAllowList,
    webAppUrl,
    connectors,
    oauth,
    slack,
    github,
    approvals,
    caSigningKey,
    approvalCap,
    demo,
    supabase,
  });
}

let cached: Config | undefined;

/**
 * The process-wide config: loads gateway/.env into process.env (without overriding
 * variables that are already set), fills the bootstrap secrets that are still unset from
 * the data directory (lib/bootstrapSecrets.ts), validates once, and returns the same object
 * on every later call. Throws ConfigError when the environment is invalid, and
 * BootstrapSecretsError when the secrets file can't be used.
 */
export function getConfig(): Config {
  if (!cached) {
    loadDotenv();
    applyBootstrapSecretsOnce();
    cached = loadConfig(process.env);
  }
  return cached;
}
