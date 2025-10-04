import "./load-env.mjs";

import { createHash } from "node:crypto";
import { hashes as edHashes } from "@noble/ed25519";

import { CityBriefingAgent } from "../dist/examples/cityBriefingAgent.js";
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

const agent = new CityBriefingAgent({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: requireEnv("AGENT_PRIVATE_KEY_B64URL"),
  tenantApiKey: requireEnv("TENANT_API_KEY"),
  openAIApiKey: requireEnv("OPENAI_API_KEY"),
  openAIModel: process.env.OPENAI_MODEL,
  defaultCountry: process.env.DEFAULT_COUNTRY,
  defaultWebhookUrl: process.env.DEFAULT_WEBHOOK_URL,
});

const city = process.env.CITY ?? "San Francisco";
const result = await agent.run(city);
console.log(JSON.stringify(result, null, 2));
