import "./load-env.mjs";

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve, isAbsolute } from "node:path";
import { hashes as edHashes } from "@noble/ed25519";

import { createGatepointAgent } from "../dist/src/index.js";
import { readGatepointEnv } from "../dist/src/legacy-env.js";

edHashes.sha512 = (message) => {
  const hash = createHash("sha512");

  if (Array.isArray(message)) {
    for (const chunk of message) {
      hash.update(chunk);
    }
  } else {
    hash.update(message);
  }

  return new Uint8Array(hash.digest());
};

const requireEnv = (key) => {
  const value = process.env[key];

  if (!value) {
    throw new Error(`Missing ${key}`);
  }

  return value;
};

// Read private key from AGENT_PRIVATE_KEY_PATH
const keyPathEnv = process.env.AGENT_PRIVATE_KEY_PATH;

if (!keyPathEnv) {
  throw new Error("Missing AGENT_PRIVATE_KEY_PATH");
}

let agentPrivateKey;
try {
  let keyPath = keyPathEnv;
  
  // If the path is relative and GATEPOINT_ENV_FILE is set, resolve relative to the .env file directory
  const envFile = readGatepointEnv("ENV_FILE");
  if (!isAbsolute(keyPath) && envFile) {
    const envFileDir = dirname(resolve(process.cwd(), envFile));
    keyPath = resolve(envFileDir, keyPath);
  }
  
  agentPrivateKey = readFileSync(keyPath, "utf8").trim();
} catch (error) {
  throw new Error(`Failed to read private key from ${keyPathEnv}: ${error.message}`);
}

const agent = createGatepointAgent({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: agentPrivateKey,
  tenantApiKey: requireEnv("TENANT_API_KEY"),
});

await agent.ready();

console.log("Agent registration + certificate complete.");
