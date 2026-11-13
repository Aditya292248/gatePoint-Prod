#!/usr/bin/env node
// Writes the .env file docker compose reads (next to docker-compose.yml), for the agent setup guide.
//
//   node scripts/setup/env.mjs                       create .env from .env.example, fill in secrets
//   node scripts/setup/env.mjs --set NAME=VALUE ...  also set non-secret values (ports, URLs, mode)
//   node scripts/setup/env.mjs --check               list which variables are set (names only)
//
// Secrets are generated here and written straight to the file; they are never printed, so they stay
// out of terminal output and an agent's chat log. Existing values are kept. --set refuses secret names:
// a person types those into .env themselves.
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./paths.mjs";

/** Generated when empty. Values are only ever written to the file. */
export const GENERATED_SECRETS = {
  GATEPOINT_JWT_SECRET: () => randomBytes(32).toString("hex"),
  GATEPOINT_ROOT_ADMIN_TOKEN: () => randomBytes(32).toString("hex"),
  GATEPOINT_VAULT_KEK_V1: () => randomBytes(32).toString("base64"),
};

/** Set when empty: the guide starts in fake mode, which needs no Google account. */
const FIRST_RUN_DEFAULTS = { GATEPOINT_CONNECTOR_MODE: "fake" };

const SECRET_NAME = /SECRET|TOKEN|KEK|PASSWORD|API_KEY/i;

/** Parses KEY=VALUE lines (comments and blank lines skipped). Values are taken literally. */
export function parseEnv(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (match) values.set(match[1], match[2].trim());
  }
  return values;
}

/** Returns `text` with each NAME=VALUE in `updates` replaced in place, or appended when missing. */
export function updateEnv(text, updates) {
  const lines = text.split(/\r?\n/);
  for (const [name, value] of Object.entries(updates)) {
    const index = lines.findIndex((line) => new RegExp(`^\\s*${name}\\s*=`).test(line));
    if (index >= 0) lines[index] = `${name}=${value}`;
    else {
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      lines.push(`${name}=${value}`, "");
    }
  }
  return lines.join("\n");
}

/** Parses `--set NAME=VALUE` arguments, refusing secrets and names compose does not read. */
export function parseSetArgs(argv) {
  const updates = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] !== "--set") continue;
    const pair = argv[i + 1] ?? "";
    i += 1;
    const match = /^(GATEPOINT_[A-Z0-9_]+)=([\s\S]*)$/.exec(pair);
    if (!match) throw new Error(`--set expects GATEPOINT_NAME=value, got "${pair.split("=")[0]}"`);
    if (SECRET_NAME.test(match[1])) {
      throw new Error(`${match[1]} is a secret: type it into .env yourself instead of passing it on the command line.`);
    }
    if (/[\r\n]/.test(match[2])) throw new Error(`${match[1]} must be a single line.`);
    updates[match[1]] = match[2];
  }
  return updates;
}

/**
 * Creates or updates `<root>/.env`. Logs variable names only, never values.
 * @param {{ root?: string, argv?: string[], log?: (line: string) => void }} [options]
 */
export function run({ root = ROOT, argv = process.argv.slice(2), log = console.log } = {}) {
  const envFile = path.join(root, ".env");
  const example = path.join(root, ".env.example");

  if (argv.includes("--check")) {
    if (!existsSync(envFile)) throw new Error(".env does not exist yet. Run: node scripts/setup/env.mjs");
    for (const [name, value] of parseEnv(readFileSync(envFile, "utf8"))) {
      log(`${name}: ${value ? "set" : "empty (compose default)"}`);
    }
    return;
  }

  const sets = parseSetArgs(argv);
  if (!existsSync(envFile)) {
    copyFileSync(example, envFile);
    log("Created .env from .env.example");
  }
  const text = readFileSync(envFile, "utf8");
  const current = parseEnv(text);
  const updates = {};
  for (const [name, generate] of Object.entries(GENERATED_SECRETS)) {
    if (!current.get(name)) updates[name] = generate();
  }
  for (const [name, value] of Object.entries(FIRST_RUN_DEFAULTS)) {
    if (!current.get(name)) updates[name] = value;
  }
  Object.assign(updates, sets);

  writeFileSync(envFile, updateEnv(text, updates), { mode: 0o600 });
  try {
    chmodSync(envFile, 0o600);
  } catch {
    // Windows has no POSIX modes; the file stays private to the user's profile.
  }

  const generated = Object.keys(updates).filter((name) => name in GENERATED_SECRETS);
  if (generated.length > 0) log(`Generated (not shown): ${generated.join(", ")}`);
  for (const name of Object.keys(updates).filter((name) => !(name in GENERATED_SECRETS))) {
    log(`Set ${name}=${updates[name]}`);
  }
  if (Object.keys(updates).length === 0) log(".env already has every generated value; nothing changed");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
