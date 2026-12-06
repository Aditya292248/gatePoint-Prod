// The gateway's bootstrap secrets: the root admin token, the credential vault key and the gateway CA
// key. When the environment leaves them unset and a data directory is mounted (GATEPOINT_DATA_DIR,
// default /data), the gateway generates them once, keeps them in <dataDir>/secrets.json (mode 0600)
// and reads them back on every later start, so a stack needs no .env for its own secrets.
//
// The environment always wins over the file. A file that exists but can't be read or parsed stops the
// gateway: generating a new vault key would make every credential already in the vault unreadable.
import { randomBytes } from "crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "fs";
import path from "path";

export const DEFAULT_DATA_DIR = "/data";
export const SECRETS_FILE_NAME = "secrets.json";
const FILE_VERSION = 1;

/**
 * How each secret is generated. The formats match GENERATED_SECRETS in scripts/setup/env.mjs, which
 * writes the same values into .env; that script can't import this module (it runs on servers without
 * the gateway's TypeScript build) and the gateway image can't import it, so the two lists are kept in step.
 */
const GENERATORS = {
  ROOT_ADMIN_TOKEN: () => randomBytes(32).toString("hex"),
  VAULT_KEK_V1: () => randomBytes(32).toString("base64"),
  // Any 32 random bytes are an Ed25519 private seed.
  GW_CA_ED25519_PRIVATE_B64: () => randomBytes(32).toString("base64"),
} as const;

/** The names secrets.json may hold. Anything else means the file is not ours, so the gateway stops. */
const STORED_NAME =
  /^(ROOT_ADMIN_TOKEN|VAULT_KEK_CURRENT_VERSION|VAULT_KEK_V[1-9][0-9]*|GW_CA_ED25519_(PRIVATE|PUBLIC)_B64)$/;
const KEK_NAME = /^VAULT_KEK_V[1-9][0-9]*$/;

/** Thrown when secrets.json can't be used; the gateway must not start. Messages never include values. */
export class BootstrapSecretsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BootstrapSecretsError";
  }
}

export interface BootstrapSecretsReport {
  /** The secrets file, or null when no data directory is mounted (nothing was read or written). */
  readonly file: string | null;
  /** Names generated on this start and saved to the file. */
  readonly generated: readonly string[];
  /** Names taken from the file because the environment left them unset. */
  readonly loaded: readonly string[];
  /** Problems worth a warning that don't stop the gateway, e.g. a file other users can read. */
  readonly warnings: readonly string[];
}

export interface BootstrapSecretsOptions {
  /** The data directory when GATEPOINT_DATA_DIR is unset. */
  readonly defaultDataDir?: string;
  /** The mount table (/proc/self/mountinfo), or null where there is none (not Linux). */
  readonly readMountinfo?: () => string | null;
}

function isUnset(value: string | undefined): boolean {
  return value === undefined || value.trim() === "";
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.message : String(error));
}

function isDirectory(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function readProcMountinfo(): string | null {
  try {
    return readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    return null;
  }
}

/** Whether `dir` is a mount point in `mountinfo` (the format of /proc/self/mountinfo). */
export function isMountPoint(dir: string, mountinfo: string): boolean {
  const target = path.posix.resolve(dir);
  for (const line of mountinfo.split("\n")) {
    // Field 5 is the mount point, with spaces, tabs, newlines and backslashes octal-escaped.
    const mountPoint = line.split(" ")[4];
    if (mountPoint === undefined) continue;
    const decoded = mountPoint.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
    if (decoded === target) return true;
  }
  return false;
}

/**
 * The data directory to use, or null for none. GATEPOINT_DATA_DIR must name an existing directory.
 * The default (/data) counts only when it is a mount point: the gateway image has an empty /data so
 * that a Docker volume mounted there is writable, and secrets generated into the container's own
 * filesystem would be lost when it is recreated, and with them every vaulted credential.
 */
function resolveDataDir(env: NodeJS.ProcessEnv, options: BootstrapSecretsOptions): string | null {
  const explicit = env.GATEPOINT_DATA_DIR?.trim();
  if (explicit) {
    if (!isDirectory(explicit)) {
      throw new BootstrapSecretsError(
        `GATEPOINT_DATA_DIR is ${explicit}, which is not a directory. Create it (or mount a volume there), or unset GATEPOINT_DATA_DIR.`,
      );
    }
    return explicit;
  }
  const dir = options.defaultDataDir ?? DEFAULT_DATA_DIR;
  if (!isDirectory(dir)) return null;
  const mountinfo = (options.readMountinfo ?? readProcMountinfo)();
  if (mountinfo === null) return dir;
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    // Use the path as given.
  }
  return isMountPoint(dir, mountinfo) || isMountPoint(real, mountinfo) ? dir : null;
}

function refuse(file: string, problem: string): never {
  throw new BootstrapSecretsError(
    [
      `${file} ${problem}`,
      "The gateway refuses to start rather than generate new secrets: a new vault key would make every stored credential unreadable.",
      `Restore the file from your backup, or fix it, then start again. (Delete it only if no credentials are stored yet.)`,
    ].join("\n"),
  );
}

/** Reads secrets.json: null when it does not exist; throws BootstrapSecretsError for anything else wrong. */
function readSecretsFile(file: string): Record<string, string> | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    refuse(file, `exists but can't be read (${errorCode(error)}).`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    refuse(file, "is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    refuse(file, "is not a JSON object.");
  }
  const { version, secrets } = parsed as { version?: unknown; secrets?: unknown };
  if (version !== FILE_VERSION) {
    refuse(file, `has version ${JSON.stringify(version)}; this gateway reads version ${FILE_VERSION}.`);
  }
  if (typeof secrets !== "object" || secrets === null || Array.isArray(secrets)) {
    refuse(file, `has no "secrets" object.`);
  }
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(secrets as Record<string, unknown>)) {
    if (!STORED_NAME.test(name)) refuse(file, `holds an unexpected entry (${name}).`);
    if (typeof value !== "string" || value.trim() === "") refuse(file, `has an empty or non-string ${name}.`);
    result[name] = value;
  }
  return result;
}

/** Writes `text` to a new file next to `file`, mode 0600, flushed to disk. Returns its path. */
function writeTempFile(file: string, text: string): string {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return temp;
}

/**
 * Saves `secrets` to `file` atomically: a reader sees the old file or the new one, never part of one.
 * With `create`, an existing file is never replaced: returns false if another process created it first.
 */
function saveSecretsFile(file: string, secrets: Record<string, string>, create: boolean): boolean {
  const text = `${JSON.stringify({ version: FILE_VERSION, secrets }, null, 2)}\n`;
  let temp: string;
  try {
    temp = writeTempFile(file, text);
  } catch (error) {
    throw new BootstrapSecretsError(
      `Can't write ${file} (${errorCode(error)}). The gateway refuses to start with secrets it can't keep: they would change on every start. Make ${path.dirname(file)} writable by the gateway's user, or set the secrets in the environment.`,
    );
  }
  try {
    if (create) {
      // link fails if the file exists, so two gateways starting on one volume can't both create it.
      linkSync(temp, file);
      unlinkSync(temp);
    } else {
      renameSync(temp, file);
    }
    return true;
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Already gone.
    }
    if (create && errorCode(error) === "EEXIST") return false;
    throw new BootstrapSecretsError(`Can't write ${file} (${errorCode(error)}).`);
  }
}

/** The secrets still missing once the environment and the file are merged, freshly generated. */
function generateMissing(env: NodeJS.ProcessEnv): Record<string, string> {
  const generated: Record<string, string> = {};
  if (isUnset(env.ROOT_ADMIN_TOKEN)) generated.ROOT_ADMIN_TOKEN = GENERATORS.ROOT_ADMIN_TOKEN();
  // Any vault setting in the environment means the operator manages the keyring: generating a key
  // for a version they named would hide a typo in their configuration.
  const vaultConfigured =
    !isUnset(env.VAULT_KEK_CURRENT_VERSION) ||
    Object.keys(env).some((name) => KEK_NAME.test(name) && !isUnset(env[name]));
  if (!vaultConfigured) {
    generated.VAULT_KEK_V1 = GENERATORS.VAULT_KEK_V1();
    generated.VAULT_KEK_CURRENT_VERSION = "1";
  }
  // A public key without its private key is a configuration error that config.ts reports.
  if (isUnset(env.GW_CA_ED25519_PRIVATE_B64) && isUnset(env.GW_CA_ED25519_PUBLIC_B64)) {
    generated.GW_CA_ED25519_PRIVATE_B64 = GENERATORS.GW_CA_ED25519_PRIVATE_B64();
  }
  return generated;
}

function permissionWarnings(file: string): string[] {
  if (process.platform === "win32") return [];
  try {
    const mode = statSync(file).mode & 0o777;
    if (mode & 0o077) {
      return [`${file} is readable by other users (mode ${mode.toString(8)}): run chmod 600 on it.`];
    }
  } catch {
    // Read a moment ago; nothing to add.
  }
  return [];
}

/**
 * Fills the unset bootstrap secrets in `env` (process.env at startup) from <dataDir>/secrets.json,
 * generating and saving any the file doesn't have yet. Values already set in `env` are never changed.
 * Does nothing when no data directory is mounted. Throws BootstrapSecretsError when the file can't be
 * read, parsed or written; `env` is unchanged then.
 */
export function applyBootstrapSecrets(
  env: NodeJS.ProcessEnv,
  options: BootstrapSecretsOptions = {},
): BootstrapSecretsReport {
  const dir = resolveDataDir(env, options);
  if (dir === null) return { file: null, generated: [], loaded: [], warnings: [] };
  const file = path.join(dir, SECRETS_FILE_NAME);

  // Twice at most: a second pass only happens when another gateway created the file in between.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const stored = readSecretsFile(file);
    const merged: NodeJS.ProcessEnv = { ...env };
    const loaded: string[] = [];
    for (const [name, value] of Object.entries(stored ?? {})) {
      if (isUnset(merged[name])) {
        merged[name] = value;
        loaded.push(name);
      }
    }
    const generated = generateMissing(merged);
    const names = Object.keys(generated);
    if (names.length > 0 && !saveSecretsFile(file, { ...stored, ...generated }, stored === null)) continue;

    // Generated names may be set to "" in env (compose passes ${GATEPOINT_X:-}): overwrite those too.
    Object.assign(env, Object.fromEntries(loaded.map((name) => [name, merged[name]])), generated);
    return {
      file,
      generated: names,
      loaded,
      warnings: stored === null && names.length === 0 ? [] : permissionWarnings(file),
    };
  }
  refuse(file, "keeps changing while the gateway reads it.");
}

/** Log lines for a report: names and the file's location, never a value. */
export function describeBootstrapSecrets(
  report: BootstrapSecretsReport | undefined,
): { level: "info" | "warn"; msg: string }[] {
  const lines: { level: "info" | "warn"; msg: string }[] = [];
  if (!report || report.file === null) return lines;
  if (report.generated.length > 0) {
    lines.push({
      level: "warn",
      msg: `Generated ${report.generated.join(", ")} and saved them to ${report.file}. Back up that file: without it, credentials stored in the vault can't be decrypted.`,
    });
  }
  if (report.loaded.length > 0) {
    lines.push({ level: "info", msg: `Using ${report.loaded.join(", ")} from ${report.file}` });
  }
  if ([...report.generated, ...report.loaded].includes("ROOT_ADMIN_TOKEN")) {
    lines.push({ level: "info", msg: `The root admin token is ROOT_ADMIN_TOKEN in ${report.file}` });
  }
  for (const warning of report.warnings) lines.push({ level: "warn", msg: warning });
  return lines;
}

let applied: BootstrapSecretsReport | undefined;

/** applyBootstrapSecrets on process.env, once per process (getConfig calls it before validating). */
export function applyBootstrapSecretsOnce(): BootstrapSecretsReport {
  applied ??= applyBootstrapSecrets(process.env);
  return applied;
}

/** What applyBootstrapSecretsOnce did, or undefined before it ran. */
export function bootstrapSecretsReport(): BootstrapSecretsReport | undefined {
  return applied;
}
