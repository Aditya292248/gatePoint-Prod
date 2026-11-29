#!/usr/bin/env node
// Writes the .env file docker compose reads (next to docker-compose.yml), for the agent setup guide.
//
//   node scripts/setup/env.mjs                       create .env from .env.example, fill in secrets
//   node scripts/setup/env.mjs --set NAME=VALUE ...  also set non-secret values (ports, URLs, mode)
//   node scripts/setup/env.mjs --check               list which variables are set (names only)
//   node scripts/setup/env.mjs --prod --domain gatepoint.example.com
//                                                    production on one server (docs/deploy.md): real
//                                                    connectors, URLs derived from the domain
//   node scripts/setup/env.mjs --prod --check        also check the file is fit for production
//   node scripts/setup/env.mjs --demo --domain demo.example.com
//                                                    the invitation-only hosted demo on its own server
//                                                    (docs/demo.md): simulated mailbox, no Google
//   node scripts/setup/env.mjs --demo --check        also check the file is fit for the hosted demo
//
// Secrets are generated here and written straight to the file; they are never printed, so they stay
// out of terminal output and an agent's chat log. Existing values are kept. --set refuses secret names:
// a person types those into .env themselves.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./paths.mjs";

/** Generated when empty. Values are only ever written to the file. */
export const GENERATED_SECRETS = {
  GATEPOINT_ROOT_ADMIN_TOKEN: () => randomBytes(32).toString("hex"),
  GATEPOINT_VAULT_KEK_V1: () => randomBytes(32).toString("base64"),
};

/** Also generated in production mode: the password of the production Postgres. */
export const PROD_GENERATED_SECRETS = {
  GATEPOINT_POSTGRES_PASSWORD: () => randomBytes(24).toString("hex"),
};

/** Set when empty: the guide starts in fake mode, which needs no Google account. */
const FIRST_RUN_DEFAULTS = { GATEPOINT_CONNECTOR_MODE: "fake" };

/** Production never runs the demo modes. Set when empty; a fake value is refused, not overwritten. */
const PROD_MODES = { GATEPOINT_CONNECTOR_MODE: "real", GATEPOINT_GOOGLE_SIGNIN_FAKE: "false" };

/**
 * The hosted demo's modes. Set when empty; anything else is refused, not overwritten. The demo runs on
 * its own server with its own .env and database, never on a production stack.
 */
const DEMO_MODES = {
  GATEPOINT_CONNECTOR_MODE: "fake",
  GATEPOINT_DEMO_MODE: "true",
  GATEPOINT_GOOGLE_SIGNIN_FAKE: "false",
};

/** Top-level domains that never name a public server. */
const RESERVED_TLDS = new Set(["localhost", "local", "internal", "invalid", "test", "example", "lan"]);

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
 * Validates the public hostname for a production server and returns it lowercased. Throws with the
 * reason for anything that is not a plain DNS name: a URL, an http address, an IP address, a name
 * with a port, or one that can never be public (localhost, .local, .test, ...).
 */
export function parseDomain(input) {
  const domain = String(input ?? "")
    .trim()
    .toLowerCase();
  if (!domain) throw new Error("The domain is empty. Pass a hostname such as gatepoint.example.com.");
  if (/^http:\/\//.test(domain)) {
    throw new Error(
      `"${domain}" is an http URL. Production is https only: pass just the hostname (gatepoint.example.com).`,
    );
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(domain) || /[/?#@\s]/.test(domain)) {
    throw new Error(
      `"${domain}" is not a bare hostname. Pass just the name, e.g. gatepoint.example.com (https is implied).`,
    );
  }
  if (/^\[[0-9a-f:.]+\]$/.test(domain) || /^[0-9a-f]*:[0-9a-f:.]*$/.test(domain)) {
    throw new Error(
      `"${domain}" is an IP address. Production needs a DNS name: certificates and Google redirect URIs don't work on a bare IP.`,
    );
  }
  if (domain.includes(":")) {
    throw new Error(`"${domain}" has a port. Caddy serves 443 only: pass just the hostname (gatepoint.example.com).`);
  }
  const labels = domain.split(".");
  if (labels.every((label) => /^\d+$/.test(label)) || /^\d+$/.test(labels[labels.length - 1])) {
    throw new Error(
      `"${domain}" is an IP address. Production needs a DNS name: certificates and Google redirect URIs don't work on a bare IP.`,
    );
  }
  if (
    labels.length < 2 ||
    !labels.every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    domain.length > 253
  ) {
    throw new Error(
      `"${domain}" is not a valid public hostname. Use letters, digits and hyphens in at least two labels, e.g. gatepoint.example.com.`,
    );
  }
  if (RESERVED_TLDS.has(labels[labels.length - 1])) {
    throw new Error(
      `"${domain}" cannot be a public name (.${labels[labels.length - 1]}). Use a domain you own, e.g. gatepoint.example.com.`,
    );
  }
  return domain;
}

/** Every public URL, derived from the domain. docker-compose.prod.yml derives the same ones itself. */
export function prodUrls(domain) {
  const origin = `https://${domain}`;
  return {
    GATEPOINT_PUBLIC_BASE_URL: origin,
    GATEPOINT_WEB_APP_URL: origin,
    GATEPOINT_GOOGLE_REDIRECT_URI: `${origin}/v1/connections/google/callback`,
    GATEPOINT_GOOGLE_SIGNIN_REDIRECT_URI: `${origin}/v1/portal/google/callback`,
  };
}

/**
 * Checks `.env` values (a Map) for a production server. Problems stop the setup; warnings are printed.
 * Messages name variables, never their values.
 * @returns {{ problems: string[], warnings: string[] }}
 */
export function checkProd(values) {
  const get = (name) => (values.get(name) ?? "").trim();
  const problems = [];
  const warnings = [];

  let domain = "";
  try {
    domain = parseDomain(get("GATEPOINT_DOMAIN") || null);
  } catch (error) {
    problems.push(`GATEPOINT_DOMAIN: ${error.message}`);
  }

  const mode = get("GATEPOINT_CONNECTOR_MODE").toLowerCase();
  if (mode && mode !== "real") {
    problems.push(
      "GATEPOINT_CONNECTOR_MODE must be real in production: fake serves an in-memory demo mailbox instead of Gmail.",
    );
  }
  if (get("GATEPOINT_DEMO_MODE").toLowerCase() === "true") {
    problems.push(
      "GATEPOINT_DEMO_MODE=true is the invitation-only hosted demo, not production. Deploy the demo on its own server with --demo (docs/demo.md).",
    );
  }
  const fakeSignin = get("GATEPOINT_GOOGLE_SIGNIN_FAKE").toLowerCase();
  if (fakeSignin === "true") {
    problems.push(
      "GATEPOINT_GOOGLE_SIGNIN_FAKE=true is refused in production: it signs every visitor in as one shared demo user. Set it to false.",
    );
  } else if (fakeSignin && fakeSignin !== "false") {
    problems.push("GATEPOINT_GOOGLE_SIGNIN_FAKE must be false in production.");
  }

  if (domain) {
    for (const [name, expected] of Object.entries(prodUrls(domain))) {
      const value = get(name);
      if (!value || value === expected) continue;
      problems.push(
        /^http:\/\//i.test(value)
          ? `${name} uses http. Production is https only; it must be ${expected}.`
          : `${name} is not ${expected}. docker-compose.prod.yml forces that URL from GATEPOINT_DOMAIN; remove or fix this line.`,
      );
    }
  }
  const apiUrl = get("GATEPOINT_WEB_API_URL");
  if (apiUrl && apiUrl !== "/" && !/^https:\/\//i.test(apiUrl)) {
    problems.push("GATEPOINT_WEB_API_URL must be empty, / or an https URL in production.");
  }

  if (!get("GATEPOINT_ROOT_ADMIN_TOKEN"))
    problems.push("GATEPOINT_ROOT_ADMIN_TOKEN is empty: run this script with --prod to generate it.");
  if (!get("GATEPOINT_POSTGRES_PASSWORD"))
    problems.push("GATEPOINT_POSTGRES_PASSWORD is empty: run this script with --prod to generate it.");
  const kek = get("GATEPOINT_VAULT_KEK_V1");
  if (!kek) problems.push("GATEPOINT_VAULT_KEK_V1 is empty: run this script with --prod to generate it.");
  else if (Buffer.from(kek, "base64").length !== 32) {
    problems.push("GATEPOINT_VAULT_KEK_V1 must be 32 random bytes, base64 (openssl rand -base64 32).");
  }

  if (!get("GATEPOINT_SIGNUP_ALLOWED_EMAILS")) {
    warnings.push(
      "GATEPOINT_SIGNUP_ALLOWED_EMAILS is empty: anyone who can open the URL can sign up and create a workspace. Set it to the pilot's emails (and @domain entries) before you share the URL.",
    );
  }
  if (!get("GATEPOINT_GOOGLE_CLIENT_ID") || !get("GATEPOINT_GOOGLE_CLIENT_SECRET")) {
    warnings.push(
      "GATEPOINT_GOOGLE_CLIENT_ID / GATEPOINT_GOOGLE_CLIENT_SECRET are empty: nobody can sign in with Google or connect Gmail until you create the Google client and type them into .env (docs/deploy.md).",
    );
  }
  return { problems, warnings };
}

/** The hosted demo's public URLs: one origin for the web UI, /mcp and the OAuth callbacks. No Google. */
export function demoUrls(domain) {
  const origin = `https://${domain}`;
  return { GATEPOINT_PUBLIC_BASE_URL: origin, GATEPOINT_WEB_APP_URL: origin };
}

/**
 * Checks `.env` values (a Map) for the hosted demo (docker-compose.demo.yml). Problems stop the setup;
 * warnings are printed. Messages name variables, never their values.
 * @returns {{ problems: string[], warnings: string[] }}
 */
export function checkDemo(values) {
  const get = (name) => (values.get(name) ?? "").trim();
  const problems = [];
  const warnings = [];

  let domain = "";
  try {
    domain = parseDomain(get("GATEPOINT_DOMAIN") || null);
  } catch (error) {
    problems.push(`GATEPOINT_DOMAIN: ${error.message}`);
  }

  if (get("GATEPOINT_CONNECTOR_MODE").toLowerCase() !== "fake") {
    problems.push(
      "GATEPOINT_CONNECTOR_MODE must be fake for the hosted demo: visitors get the simulated mailbox, never a real Gmail account.",
    );
  }
  if (get("GATEPOINT_DEMO_MODE").toLowerCase() !== "true") {
    problems.push("GATEPOINT_DEMO_MODE must be true for the hosted demo: invitations are the only way in.");
  }
  if (get("GATEPOINT_GOOGLE_SIGNIN_FAKE").toLowerCase() === "true") {
    problems.push(
      "GATEPOINT_GOOGLE_SIGNIN_FAKE=true is refused for the hosted demo: it signs every visitor in as one shared user. Set it to false.",
    );
  }
  for (const name of ["GATEPOINT_GOOGLE_CLIENT_ID", "GATEPOINT_GOOGLE_CLIENT_SECRET"]) {
    if (get(name)) {
      problems.push(
        `${name} is set: the hosted demo never uses Google. Remove it (it belongs on the production server).`,
      );
    }
  }
  if (domain) {
    for (const [name, expected] of Object.entries(demoUrls(domain))) {
      const value = get(name);
      if (value && value !== expected) {
        problems.push(`${name} is not ${expected}. The demo serves the web UI, /mcp and OAuth on one origin.`);
      }
    }
  }
  const apiUrl = get("GATEPOINT_WEB_API_URL");
  if (apiUrl && apiUrl !== "/") {
    problems.push("GATEPOINT_WEB_API_URL must be empty or / for the hosted demo (one origin).");
  }

  if (!get("GATEPOINT_ROOT_ADMIN_TOKEN"))
    problems.push("GATEPOINT_ROOT_ADMIN_TOKEN is empty: run this script with --demo to generate it.");
  if (!get("GATEPOINT_POSTGRES_PASSWORD"))
    problems.push("GATEPOINT_POSTGRES_PASSWORD is empty: run this script with --demo to generate it.");
  const kek = get("GATEPOINT_VAULT_KEK_V1");
  if (!kek) problems.push("GATEPOINT_VAULT_KEK_V1 is empty: run this script with --demo to generate it.");
  else if (Buffer.from(kek, "base64").length !== 32) {
    problems.push("GATEPOINT_VAULT_KEK_V1 must be 32 random bytes, base64 (openssl rand -base64 32).");
  }

  if (get("GATEPOINT_SIGNUP_ALLOWED_EMAILS")) {
    warnings.push(
      "GATEPOINT_SIGNUP_ALLOWED_EMAILS is ignored by the hosted demo: public sign-up is closed and invitations are the only way in.",
    );
  }
  return { problems, warnings };
}

/** The value after `--name`, or from `--name=value`; undefined when the flag is absent. */
function flagValue(argv, name) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === name) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value.`);
      return value;
    }
    if (argv[i].startsWith(`${name}=`)) return argv[i].slice(name.length + 1);
  }
  return undefined;
}

function logWarnings(log, warnings) {
  for (const warning of warnings) {
    log("");
    log(`!!! WARNING: ${warning}`);
  }
}

/**
 * Creates or updates `<root>/.env`. Logs variable names only, never values.
 * @param {{ root?: string, argv?: string[], log?: (line: string) => void }} [options]
 */
export function run({ root = ROOT, argv = process.argv.slice(2), log = console.log } = {}) {
  const envFile = path.join(root, ".env");
  const example = path.join(root, ".env.example");
  const prod = argv.includes("--prod");
  const demo = argv.includes("--demo");
  if (prod && demo) throw new Error("--prod and --demo are separate deployments, each on its own server: pick one.");
  // Production or the hosted demo: a public server with generated secrets and URLs from the domain.
  const deployed = prod || demo;
  const target = prod ? "production" : "the hosted demo";
  const check = prod ? checkProd : checkDemo;
  if (!deployed && flagValue(argv, "--domain") !== undefined)
    throw new Error("--domain is only for production: add --prod (or --demo for the hosted demo).");

  if (argv.includes("--check")) {
    if (!existsSync(envFile)) throw new Error(".env does not exist yet. Run: node scripts/setup/env.mjs");
    const values = parseEnv(readFileSync(envFile, "utf8"));
    for (const [name, value] of values) {
      log(`${name}: ${value ? "set" : "empty (compose default)"}`);
    }
    if (deployed) {
      const { problems, warnings } = check(values);
      logWarnings(log, warnings);
      if (problems.length > 0) {
        throw new Error(`Not ready for ${target}:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
      }
      log("");
      log(prod ? "Production check passed." : "Hosted demo check passed.");
    }
    return;
  }

  const sets = parseSetArgs(argv);
  const fresh = !existsSync(envFile);
  const text = readFileSync(fresh ? example : envFile, "utf8");
  const current = parseEnv(text);
  const updates = {};
  const secrets = deployed ? { ...GENERATED_SECRETS, ...PROD_GENERATED_SECRETS } : GENERATED_SECRETS;
  for (const [name, generate] of Object.entries(secrets)) {
    if (!current.get(name)) updates[name] = generate();
  }

  let domain = "";
  if (deployed) {
    const flag = prod ? "--prod" : "--demo";
    const wanted = flagValue(argv, "--domain") ?? sets.GATEPOINT_DOMAIN ?? current.get("GATEPOINT_DOMAIN");
    if (!wanted) throw new Error(`${flag} needs the public hostname: ${flag} --domain gatepoint.example.com`);
    domain = parseDomain(wanted);
    for (const [name, value] of Object.entries(prod ? PROD_MODES : DEMO_MODES)) {
      if (!current.get(name)) updates[name] = value;
    }
    // Derived URLs replace what the file had (a dev .env points at localhost); a --set value that
    // disagrees is kept so that the check below refuses it.
    Object.assign(updates, prod ? prodUrls(domain) : demoUrls(domain));
  } else {
    for (const [name, value] of Object.entries(FIRST_RUN_DEFAULTS)) {
      if (!current.get(name)) updates[name] = value;
    }
  }
  Object.assign(updates, sets);
  if (deployed) updates.GATEPOINT_DOMAIN = domain;

  let warnings = [];
  if (deployed) {
    const result = check(new Map([...current, ...Object.entries(updates)]));
    if (result.problems.length > 0) {
      throw new Error(
        `Refusing the ${prod ? "production" : "hosted demo"} setup; nothing was written:\n${result.problems.map((problem) => `  - ${problem}`).join("\n")}`,
      );
    }
    warnings = result.warnings;
  }

  writeFileSync(envFile, updateEnv(text, updates), { mode: 0o600 });
  try {
    chmodSync(envFile, 0o600);
  } catch {
    // Windows has no POSIX modes; the file stays private to the user's profile.
  }

  if (fresh) log("Created .env from .env.example");
  const generated = Object.keys(updates).filter((name) => name in secrets);
  if (generated.length > 0) log(`Generated (not shown): ${generated.join(", ")}`);
  for (const name of Object.keys(updates).filter((name) => !(name in secrets))) {
    log(`Set ${name}=${updates[name]}`);
  }
  if (Object.keys(updates).length === 0) log(".env already has every generated value; nothing changed");

  if (prod) {
    const urls = prodUrls(domain);
    log("");
    log("Register both at Google (Authorized redirect URIs of the OAuth client):");
    log(`  ${urls.GATEPOINT_GOOGLE_REDIRECT_URI}`);
    log(`  ${urls.GATEPOINT_GOOGLE_SIGNIN_REDIRECT_URI}`);
    log("");
    log("Back up GATEPOINT_VAULT_KEK_V1 from .env somewhere other than the database backups:");
    log("without it every stored Google and Slack credential is unreadable.");
    logWarnings(log, warnings);
    log("");
    log("Next: docs/deploy.md, then docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build");
  }
  if (demo) {
    log("");
    log(`The demo will answer at https://${domain}: web UI, /mcp and OAuth on one origin, no Google.`);
    logWarnings(log, warnings);
    log("");
    log("Next: docs/demo.md, then");
    log("  docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.demo.yml up -d --build");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
