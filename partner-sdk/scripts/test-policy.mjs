import "./load-env.mjs";

import { createHash } from "node:crypto";
import { hashes as edHashes } from "@noble/ed25519";

import { ConduitAgent } from "../dist/src/agent.js";
import { ConduitHttpError } from "../dist/src/client.js";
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

const agent = new ConduitAgent({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: requireEnv("AGENT_PRIVATE_KEY_B64URL"),
  tenantApiKey: requireEnv("TENANT_API_KEY"),
});

await agent.ready();

console.log("1) Allowed call: Open-Meteo");
const allowed = await agent.invokeHttp(
  {
    url: "https://api.open-meteo.com/v1/forecast?latitude=37.7793&longitude=-122.4193&current=temperature_2m",
    method: "GET",
  },
  { meta: { stage: "weather" }, toolId: "https://api.open-meteo.com" },
);
console.log(" -> status", allowed.data.response.status);

console.log("2) Blocked call: example.org (should fail)");
try {
  await agent.invokeHttp(
    { url: "https://example.org", method: "GET" },
    { meta: { stage: "blocked_test" }, toolId: "https://example.org" },
  );
  console.log(" -> unexpectedly succeeded");
} catch (error) {
  if (error instanceof ConduitHttpError) {
    console.log(" -> gateway blocked call:", error.status, JSON.stringify(error.body));
  } else {
    console.log(" -> unexpected error", error);
  }
}
