import "./load-env.js";

import { createHash } from "node:crypto";
import * as ed from "@noble/ed25519";

import { createGatepointAgent } from "./src/agent.ts";

ed.hashes.sha512 = (message: Uint8Array | Uint8Array[]) => {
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

const requireEnv = (key: string): string => {
  const value = process.env[key];

  if (!value) {
    throw new Error(`Missing ${key}`);
  }

  return value;
};

const agent = createGatepointAgent({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: requireEnv("AGENT_PRIVATE_KEY_B64URL"),
  tenantApiKey: requireEnv("TENANT_API_KEY"),
});

await agent.ready();

console.log("Agent registration + certificate complete.");
