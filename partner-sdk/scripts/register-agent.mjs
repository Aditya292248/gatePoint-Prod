import "./load-env.mjs";

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve, isAbsolute } from "node:path";
import { hashes as edHashes } from "@noble/ed25519";

import { createConduitAgent } from "../dist/src/index.js";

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

// Support both AGENT_PRIVATE_KEY_B64URL (direct key) and AGENT_PRIVATE_KEY_PATH (file path)
let agentPrivateKey = process.env.AGENT_PRIVATE_KEY_B64URL;

if (!agentPrivateKey && process.env.AGENT_PRIVATE_KEY_PATH) {
  try {
    let keyPath = process.env.AGENT_PRIVATE_KEY_PATH;
    
    // If the path is relative and CONDUIT_ENV_FILE is set, resolve relative to the .env file directory
    if (!isAbsolute(keyPath) && process.env.CONDUIT_ENV_FILE) {
      const envFileDir = dirname(resolve(process.cwd(), process.env.CONDUIT_ENV_FILE));
      keyPath = resolve(envFileDir, keyPath);
    }
    
    agentPrivateKey = readFileSync(keyPath, "utf8").trim();
  } catch (error) {
    throw new Error(`Failed to read private key from ${process.env.AGENT_PRIVATE_KEY_PATH}: ${error.message}`);
  }
}

if (!agentPrivateKey) {
  throw new Error("Missing AGENT_PRIVATE_KEY_B64URL or AGENT_PRIVATE_KEY_PATH");
}

const agent = createConduitAgent({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: agentPrivateKey,
  tenantApiKey: requireEnv("TENANT_API_KEY"),
});

await agent.ready();

console.log("Agent registration + certificate complete.");
