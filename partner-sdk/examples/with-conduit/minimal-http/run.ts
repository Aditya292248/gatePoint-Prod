import "../../../load-env.js";

import { createHash } from "node:crypto";
import * as ed from "@noble/ed25519";

import { runMinimalHttpAgent } from "./agent.js";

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

const requireEnv = (key: string): void => {
  if (!process.env[key]) {
    throw new Error(`Missing required env var: ${key}`);
  }
};

// Ensure the decorator has everything it needs to talk to the gateway.
requireEnv("BASE_URL");
requireEnv("TENANT_ID");
requireEnv("AGENT_ID");
requireEnv("AGENT_PRIVATE_KEY_B64URL");
requireEnv("TENANT_API_KEY");

await runMinimalHttpAgent();
