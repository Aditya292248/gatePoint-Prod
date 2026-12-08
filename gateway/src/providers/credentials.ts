// Where each provider's OAuth app credentials come from: the environment when it sets them, otherwise
// what an instance admin saved in the dashboard (PUT /v1/admin/providers/:id), otherwise nowhere.
//
// - The environment wins for a whole provider at a time: if it supplies the provider (or the gateway
//   runs CONNECTOR_MODE=fake, whose placeholders it supplies), the dashboard's values are ignored.
//   Never merged field by field.
// - Dashboard values live in ProviderSetting, one row per provider holding one encrypted JSON blob
//   (the vault's envelope encryption, AAD "instance|provider|<id>"). They are read into an in-memory
//   cache before the server listens, replaced right after a save or delete, and re-read every 60 s
//   so another replica catches up. Lookups are synchronous, so the provider code that reads them
//   (OAuth clients, configured() checks, the Slack signature check) stays synchronous.
import type { PrismaClient } from "@prisma/client";

import {
  GITHUB_CALLBACK_PATH,
  GOOGLE_CALLBACK_PATH,
  GOOGLE_SIGNIN_CALLBACK_PATH,
  SLACK_CALLBACK_PATH,
  getConfig,
  providerCallbackUrls,
  providerConfigFromCredentials,
  type Config,
  type CredentialProviderId,
} from "../config";
import { logger as defaultLogger, type Logger } from "../lib/logger";
import { open, seal, type RecordBinding, type SealedRecord } from "../vault/envelope";
import { PROVIDER_SETUPS, providerSetup, type ProviderSetupSpec } from "./setup";

export type CredentialSource = "env" | "dashboard" | "none";
export type ProviderValues = Readonly<Record<string, string>>;

export const PROVIDER_SETTINGS_REFRESH_MS = 60_000;
/** The longest value a field may hold; real client ids and secrets are far shorter. */
export const MAX_PROVIDER_VALUE_LENGTH = 1024;

/** Printable ASCII without spaces: every real client id, secret and slug, and nothing that breaks a header. */
const VALUE_PATTERN = /^[\x21-\x7e]+$/;

/** The record the envelope encryption binds a provider's blob to: AAD "instance|provider|<id>". */
export function providerBinding(id: string): RecordBinding {
  return { tenantId: "instance", ownerType: "provider", ownerId: id };
}

/** The providers whose config object the gateway already parses from the environment (config.ts). */
const ENV_CONFIG: { [K in CredentialProviderId]: (config: Config) => Config[K] } = {
  google: (config) => config.google,
  github: (config) => config.github,
  slack: (config) => config.slack,
};

function isCredentialProvider(id: string): id is CredentialProviderId {
  return Object.prototype.hasOwnProperty.call(ENV_CONFIG, id);
}

interface CachedProvider {
  values: ProviderValues;
  /** The provider's config built from the values; null for a provider config.ts does not parse. */
  config: Config[CredentialProviderId];
}

let cache: ReadonlyMap<string, CachedProvider> = new Map();
/** Loads started so far, and the newest one whose result is in the cache (see loadProviderSettings). */
let loadsStarted = 0;
let loadApplied = 0;

/** The values the environment supplies for a provider, or null when it supplies none. */
function fromEnvironment(id: string, spec: ProviderSetupSpec): ProviderValues | null {
  if (isCredentialProvider(id)) {
    const config = ENV_CONFIG[id](getConfig()) as Record<string, unknown> | null;
    if (!config) return null;
    return Object.fromEntries(spec.fields.map((field) => [field.key, String(config[field.key] ?? "")]));
  }
  // A provider config.ts does not parse: its fields' variables. Any one of them set means the
  // environment owns the provider; config.ts refuses to start with only one of a client id and secret.
  const values = spec.fields.map((field) => [field.key, process.env[field.env]?.trim() ?? ""] as const);
  return values.some(([, value]) => value) ? Object.fromEntries(values) : null;
}

/**
 * The provider's credentials by field key: the environment's when it supplies the provider,
 * otherwise the dashboard's, otherwise null. Synchronous: reads the cache.
 */
export function providerCredentials(id: string): ProviderValues | null {
  const spec = providerSetup(id);
  if (!spec) return null;
  return fromEnvironment(id, spec) ?? cache.get(id)?.values ?? null;
}

/** Which of the two supplies the provider's credentials now. */
export function credentialSource(id: string): CredentialSource {
  const spec = providerSetup(id);
  if (!spec) return "none";
  if (fromEnvironment(id, spec)) return "env";
  return cache.has(id) ? "dashboard" : "none";
}

/**
 * The provider's config (client, redirect URIs, endpoints) as the code that calls it needs it: the
 * environment's (including CONNECTOR_MODE=fake placeholders), otherwise one built from the
 * dashboard's values, otherwise null. Every reader of Google, GitHub or Slack settings goes through
 * here instead of getConfig().google/github/slack. The object is the same until the values change.
 */
export function providerConfig<K extends CredentialProviderId>(id: K): Config[K] {
  const fromEnv = ENV_CONFIG[id](getConfig());
  if (fromEnv) return fromEnv;
  return (cache.get(id)?.config ?? null) as Config[K];
}

/** The callback URLs a configured provider's config actually sends, by callback path. */
function configuredCallbacks(id: string): Record<string, string> {
  if (!isCredentialProvider(id)) return {};
  if (id === "google") {
    const google = providerConfig("google");
    return google
      ? { [GOOGLE_CALLBACK_PATH]: google.redirectUri, [GOOGLE_SIGNIN_CALLBACK_PATH]: google.signInRedirectUri }
      : {};
  }
  if (id === "github") {
    const github = providerConfig("github");
    return github ? { [GITHUB_CALLBACK_PATH]: github.redirectUri } : {};
  }
  const slack = providerConfig("slack");
  return slack ? { [SLACK_CALLBACK_PATH]: slack.redirectUri } : {};
}

/**
 * The callback URLs to register at the provider, in its setup spec's order: exactly the redirect URIs
 * its flows send (config.ts's providerCallbackUrls, the function the flows' configs are built with;
 * for a configured provider, read back from that config). Gateway setup, the connect pre-flight and
 * the "didn't finish" banner all show these.
 */
export function providerCallbackUrlList(id: string): string[] {
  const spec = providerSetup(id);
  if (!spec) return [];
  const urls = {
    ...providerCallbackUrls(id, process.env, getConfig().oauth.publicBaseUrl, spec.callbackPaths),
    ...configuredCallbacks(id),
  };
  return spec.callbackPaths.map((path) => urls[path]);
}

/** The values keyed by their environment variable names, for config.ts's parsers. */
function asEnvironment(spec: ProviderSetupSpec, values: ProviderValues): Record<string, string> {
  return Object.fromEntries(spec.fields.map((field) => [field.env, values[field.key] ?? ""]));
}

export type ProviderValuesCheck =
  | { ok: true; values: ProviderValues }
  | { ok: false; code: "invalid_body" | "unknown_field" | "missing_field" | "invalid_value"; message: string };

/**
 * Checks values for a provider against its spec. `input` replaces the saved values field by field:
 * a field left out (or empty) keeps its saved value, so an admin can change the client id without
 * pasting the secret again. Every field must end up set; unknown fields are refused; and the result
 * must pass the same checks config.ts applies to the environment (e.g. a numeric GitHub App ID).
 */
export function checkProviderValues(
  id: string,
  input: unknown,
  saved: ProviderValues | null,
  { patterns = true }: { patterns?: boolean } = {},
): ProviderValuesCheck {
  const spec = providerSetup(id);
  if (!spec) return { ok: false, code: "invalid_body", message: `Unknown provider "${id}".` };
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, code: "invalid_body", message: "values must be an object of field values." };
  }
  const known = new Map(spec.fields.map((field) => [field.key, field]));
  const values: Record<string, string> = {};
  for (const field of spec.fields) {
    const previous = saved?.[field.key];
    if (previous) values[field.key] = previous;
  }
  for (const [key, raw] of Object.entries(input)) {
    const field = known.get(key);
    if (!field) return { ok: false, code: "unknown_field", message: `${spec.name} has no field "${key}".` };
    if (typeof raw !== "string") {
      return { ok: false, code: "invalid_value", message: `${field.label} must be a string.` };
    }
    const value = raw.trim();
    if (!value) continue;
    if (value.length > MAX_PROVIDER_VALUE_LENGTH || !VALUE_PATTERN.test(value)) {
      return {
        ok: false,
        code: "invalid_value",
        message: `${field.label} must be at most ${MAX_PROVIDER_VALUE_LENGTH} printable characters, with no spaces.`,
      };
    }
    values[key] = value;
  }
  const missing = spec.fields.filter((field) => !values[field.key]);
  if (missing.length) {
    return {
      ok: false,
      code: "missing_field",
      message: `${spec.name} needs ${missing.map((field) => field.label).join(", ")}.`,
    };
  }
  // Shapes check what an admin enters, not rows saved before they existed (cacheEntry passes false), so
  // an upgrade never turns off a provider that works.
  const misshapen = patterns
    ? spec.fields.find((field) => field.pattern && !field.pattern.test(values[field.key]))
    : undefined;
  if (misshapen) {
    return {
      ok: false,
      code: "invalid_value",
      message: `${misshapen.label} doesn't look right. ${misshapen.patternHint ?? ""}`.trim(),
    };
  }
  if (isCredentialProvider(id)) {
    const { issues } = providerConfigFromCredentials(id, asEnvironment(spec, values), getConfig());
    if (issues.length) return { ok: false, code: "invalid_value", message: describeIssues(spec, issues) };
  }
  return { ok: true, values: Object.freeze(values) };
}

/** How long a live check waits for the provider before reporting it unreachable. */
export const PROVIDER_VERIFY_TIMEOUT_MS = 5_000;

export type ProviderVerifyOutcome =
  /** Checked and accepted, or the provider has no live check (`checked: false`). */
  | { ok: true; checked: boolean }
  | { ok: false; code: "provider_rejected"; fields: readonly string[]; message: string }
  | { ok: false; code: "provider_unreachable"; message: string };

/**
 * Asks the provider whether it accepts checked values (its spec's verify), against the endpoints the
 * gateway will use with them. A provider that cannot be reached within timeoutMs, or that answers in
 * a way that settles nothing, is provider_unreachable: never reported as wrong credentials.
 */
export async function verifyProviderValues(
  id: string,
  values: ProviderValues,
  { timeoutMs = PROVIDER_VERIFY_TIMEOUT_MS, log = defaultLogger }: { timeoutMs?: number; log?: Logger } = {},
): Promise<ProviderVerifyOutcome> {
  const spec = providerSetup(id);
  if (!spec) throw new Error(`Unknown provider "${id}".`);
  if (!spec.verify) return { ok: true, checked: false };
  const config = isCredentialProvider(id)
    ? (providerConfigFromCredentials(id, asEnvironment(spec, values), getConfig()).config as object | null)
    : null;
  const settings = Object.fromEntries(
    Object.entries(config ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
  const unreachable = `Couldn't reach ${spec.name} to check these credentials, so they were not saved. Try again in a minute.`;
  try {
    const result = await spec.verify(values, {
      fetch: (url, init) => fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) }),
      settings,
    });
    if (result.ok) return { ok: true, checked: true };
    if (result.reason === "rejected") {
      return { ok: false, code: "provider_rejected", fields: result.fields, message: result.message };
    }
    return { ok: false, code: "provider_unreachable", message: `${result.message} Nothing was saved.` };
  } catch (err) {
    log.warn({ err, provider: id }, "Could not reach the provider to check its credentials");
    return { ok: false, code: "provider_unreachable", message: unreachable };
  }
}

/** config.ts names environment variables in its messages; the form names fields. */
function describeIssues(spec: ProviderSetupSpec, issues: string[]): string {
  return issues
    .map((issue) => spec.fields.reduce((text, field) => text.replaceAll(field.env, field.label), issue))
    .join(" ");
}

/** The cache entry for one decrypted row, or null when its values no longer pass the spec. */
function cacheEntry(id: string, values: ProviderValues, log: Logger): CachedProvider | null {
  const spec = providerSetup(id);
  if (!spec) return null;
  const check = checkProviderValues(id, values, null, { patterns: false });
  if (!check.ok) {
    log.error({ provider: id, code: check.code }, "Saved provider settings no longer pass their checks; ignoring them");
    return null;
  }
  const config = isCredentialProvider(id)
    ? providerConfigFromCredentials(id, asEnvironment(spec, check.values), getConfig()).config
    : null;
  return { values: check.values, config };
}

type ProviderSettingsDb = Pick<PrismaClient, "providerSetting">;

/** Encrypts a provider's values for its row. */
export function sealProviderValues(id: string, values: ProviderValues): SealedRecord {
  return seal(Buffer.from(JSON.stringify(values), "utf8"), providerBinding(id), getConfig().vault);
}

/** Decrypts a provider's row. Throws VaultError when it was tampered with or sealed for another provider. */
export function openProviderValues(id: string, record: SealedRecord): ProviderValues {
  const parsed: unknown = JSON.parse(open(record, providerBinding(id), getConfig().vault).toString("utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Provider settings for ${id} are not an object.`);
  }
  return Object.freeze(
    Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    ),
  );
}

/**
 * Reads every ProviderSetting row into the cache, replacing it. Throws only when the database cannot
 * be read.
 *
 * - A row that cannot be decrypted (a vault key that was removed, a vault problem, tampering) keeps
 *   the provider's last values, logged as an error each time, so one bad read does not turn a working
 *   provider off. With no last values (a fresh process) the provider reads as not configured rather
 *   than failing every request.
 * - A row deleted since the last read drops its provider.
 * - Loads can overlap (the 60 s refresh and a save). A load's result is used only if no load started
 *   after it has already been used, so a refresh that read the table before a save cannot put the old
 *   values back.
 */
export async function loadProviderSettings(db: ProviderSettingsDb, log: Logger = defaultLogger): Promise<void> {
  const load = ++loadsStarted;
  const rows = await db.providerSetting.findMany();
  if (load < loadApplied) return;
  const next = new Map<string, CachedProvider>();
  for (const row of rows) {
    if (!providerSetup(row.provider)) continue;
    let values: ProviderValues;
    try {
      values = openProviderValues(row.provider, row);
    } catch (err) {
      const previous = cache.get(row.provider);
      if (previous) next.set(row.provider, previous);
      log.error(
        { err, provider: row.provider, kekVersion: row.kekVersion },
        previous
          ? "Saved provider settings could not be decrypted; still using the last values read. Check VAULT_KEK_V* on every replica."
          : "Saved provider settings could not be decrypted; the provider is not configured. Check VAULT_KEK_V* on every replica.",
      );
      continue;
    }
    const entry = cacheEntry(row.provider, values, log);
    if (entry) next.set(row.provider, entry);
  }
  loadApplied = load;
  cache = next;
}

/** Re-reads the settings every intervalMs (default 60 s) so a save on another replica is picked up. */
export function startProviderSettingsRefresh(
  db: ProviderSettingsDb,
  { intervalMs = PROVIDER_SETTINGS_REFRESH_MS, log = defaultLogger }: { intervalMs?: number; log?: Logger } = {},
): { stop(): void } {
  const timer = setInterval(() => {
    loadProviderSettings(db, log).catch((err: unknown) =>
      log.error({ err }, "Refreshing provider settings failed; keeping the last ones read"),
    );
  }, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

/** Saves a provider's checked values (encrypted) and reloads the cache, so the next request uses them. */
export async function saveProviderSettings(
  db: ProviderSettingsDb,
  id: string,
  values: ProviderValues,
  updatedByUserId: string,
  log: Logger = defaultLogger,
): Promise<void> {
  const sealed = sealProviderValues(id, values);
  await db.providerSetting.upsert({
    where: { provider: id },
    create: { provider: id, ...sealed, updatedByUserId },
    update: { ...sealed, updatedByUserId },
  });
  await loadProviderSettings(db, log);
}

/** Deletes a provider's dashboard values and reloads the cache. Returns whether there were any. */
export async function deleteProviderSettings(
  db: ProviderSettingsDb,
  id: string,
  log: Logger = defaultLogger,
): Promise<boolean> {
  const { count } = await db.providerSetting.deleteMany({ where: { provider: id } });
  await loadProviderSettings(db, log);
  return count > 0;
}

/** The dashboard's saved values for a provider (whether or not the environment overrides them). */
export function dashboardValues(id: string): ProviderValues | null {
  return cache.get(id)?.values ?? null;
}

/** Every provider the dashboard can configure, in display order. */
export function configurableProviders(): Array<{ id: string; spec: ProviderSetupSpec }> {
  return Object.entries(PROVIDER_SETUPS).map(([id, spec]) => ({ id, spec }));
}

/** Tests only: empties the cache. */
export function resetProviderSettingsCache(): void {
  cache = new Map();
  loadApplied = loadsStarted;
}
