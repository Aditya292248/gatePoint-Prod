#!/usr/bin/env node
// Sets up an offline demo on a local docker compose stack running with CONNECTOR_MODE=fake, so an
// MCP client can list and call Gatepoint's tools before any Google account is involved:
//
//   node scripts/setup/demo.mjs [--url http://localhost:3000]
//
// 1. signs up a demo workspace and user (random password, saved to .gatepoint/demo-account.txt),
// 2. creates an agent and a rule for it: allow, but ask before mail goes outside the workspace,
// 3. gives the user a demo Gmail connection (the fake connector's in-memory mailbox; dev databases only),
// 4. mints an agent grant token and saves it to .gatepoint/demo-agent-token,
// 5. checks the token by listing the tools over MCP.
//
// The password and token are written to files and never printed.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "./env.mjs";
import { ROOT } from "./paths.mjs";

const OUT_DIR = path.join(ROOT, ".gatepoint");
export const TOKEN_FILE = path.join(OUT_DIR, "demo-agent-token");
const ACCOUNT_FILE = path.join(OUT_DIR, "demo-account.txt");

const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.send",
];

/** The gateway URL: --url, else http://localhost:<GATEPOINT_GATEWAY_PORT from .env, default 3000>. */
export function gatewayUrl(argv, envText) {
  const index = argv.indexOf("--url");
  if (index >= 0 && argv[index + 1]) return argv[index + 1].replace(/\/+$/, "");
  const port = envText ? parseEnv(envText).get("GATEPOINT_GATEWAY_PORT") : "";
  return `http://localhost:${port || "3000"}`;
}

// The actions that send mail somewhere, where the "ask before mail leaves the workspace" condition applies.
const MAIL_OUT_ACTIONS = new Set(["gmail.create_draft", "gmail.forward"]);
const EXTERNAL_ASK = { field: "derived.external_recipients", operator: "equals", value: true, effect: "ASK" };

/**
 * The demo agent's permission-grid rules (PUT /v1/dashboard/rules/:agentId/:actionId bodies): every
 * action allowed, but mail to anyone outside the workspace waits for approval.
 */
export function demoRules(actionIds) {
  return actionIds.map((actionId) => ({
    actionId,
    body: { effect: "ALLOW", conditions: MAIL_OUT_ACTIONS.has(actionId) ? [EXTERNAL_ASK] : [] },
  }));
}

/** Reads a JSON-RPC result from a JSON or an SSE (text/event-stream) response body. */
export function rpcResult(contentType, body) {
  let message;
  if ((contentType ?? "").includes("text/event-stream")) {
    const data = body
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .pop();
    message = JSON.parse(data ?? "null");
  } else {
    message = JSON.parse(body);
  }
  if (!message || message.error) throw new Error(`MCP error: ${JSON.stringify(message?.error ?? message)}`);
  return message.result;
}

async function call(base, method, pathname, { body, session } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(session ? { "X-Root-Admin-Token": session } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${pathname} answered ${res.status}: ${text.slice(0, 300)}`);
  return { res, json: text ? JSON.parse(text) : {} };
}

function compose(args, input) {
  const result = spawnSync("docker", ["compose", ...args], { cwd: ROOT, input, encoding: "utf8" });
  if (result.error) throw new Error(`docker compose ${args.join(" ")} failed: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`docker compose ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

async function listTools(base, token) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: `Bearer ${token}`,
  };
  const post = async (id, method, params) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`POST /mcp ${method} answered ${res.status}: ${text.slice(0, 300)}`);
    return rpcResult(res.headers.get("content-type"), text);
  };
  await post(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "gatepoint-setup", version: "0.0.0" },
  });
  const { tools } = await post(2, "tools/list", {});
  return tools.map((tool) => tool.name);
}

export async function run({ argv = process.argv.slice(2), log = console.log } = {}) {
  const envFile = path.join(ROOT, ".env");
  const base = gatewayUrl(argv, existsSync(envFile) ? readFileSync(envFile, "utf8") : "");

  const ready = await fetch(`${base}/readyz`).catch(() => null);
  if (!ready?.ok) throw new Error(`${base}/readyz is not answering 200. Start the stack first (step 5).`);

  // The demo connection has no Google credential behind it, so it only works with the fake connector.
  const mode = compose(["exec", "-T", "gateway", "printenv", "CONNECTOR_MODE"]);
  if (mode !== "fake") {
    throw new Error(`The gateway runs with CONNECTOR_MODE=${mode || "real"}; the demo needs fake mode (step 4).`);
  }

  const suffix = randomBytes(3).toString("hex");
  const email = `demo-${suffix}@example.com`;
  const password = randomBytes(18).toString("base64url");
  const signup = await call(base, "POST", "/v1/portal/signup", {
    body: { tenant_name: `Gatepoint demo ${suffix}`, email, password },
  });
  const { tenant_id: tenantId, user_id: userId } = signup.json;
  const session = signup.res.headers
    .getSetCookie()
    .map((cookie) => /^gp_session=([^;]+)/.exec(cookie)?.[1])
    .find(Boolean);
  if (!session) throw new Error("Sign-up returned no gp_session cookie.");
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(ACCOUNT_FILE, `Web UI sign-in for the local demo workspace\nemail: ${email}\npassword: ${password}\n`, {
    mode: 0o600,
  });

  const agent = await call(base, "POST", "/v1/dashboard/agents", { session, body: { name: "coding-agent" } });
  const agentId = agent.json.agent.id;
  const grid = await call(base, "GET", "/v1/dashboard/rules", { session });
  for (const rule of demoRules(grid.json.actions.map((action) => action.id))) {
    const path = `/v1/dashboard/rules/${encodeURIComponent(agentId)}/${encodeURIComponent(rule.actionId)}`;
    await call(base, "PUT", path, { session, body: rule.body });
  }

  for (const id of [tenantId, userId]) {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Unexpected id from the gateway: ${id}`);
  }
  const sql = `INSERT INTO "Connection" ("id", "tenantId", "userId", "connectorId", "externalAccountId", "externalEmail", "grantedScopes", "updatedAt")
VALUES ('demo-mailbox-${userId}', '${tenantId}', '${userId}', 'gmail', 'demo-mailbox', 'priya@acme.com',
        ARRAY[${GMAIL_SCOPES.map((scope) => `'${scope}'`).join(", ")}], now())
ON CONFLICT DO NOTHING;`;
  compose(["exec", "-T", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-q", "-U", "gatepoint", "-d", "gatepoint"], sql);

  const grant = await call(base, "POST", `/v1/dashboard/agents/${agentId}/grants`, { session });
  writeFileSync(TOKEN_FILE, grant.json.token, { mode: 0o600 });

  const tools = await listTools(base, grant.json.token);
  log(`Demo workspace ready at ${base}`);
  log("Web UI sign-in: .gatepoint/demo-account.txt (not shown)");
  log("Agent grant token: .gatepoint/demo-agent-token (not shown)");
  log(`tools/list: ${tools.join(", ") || "(none)"}`);
  if (tools.length === 0) throw new Error("tools/list returned no tools; see Troubleshooting in the guide.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
