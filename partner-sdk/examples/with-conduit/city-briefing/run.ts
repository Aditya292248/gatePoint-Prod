import "../../../load-env.js";

import { createHash } from "node:crypto";
import * as ed from "@noble/ed25519";

import { CityBriefingAgent } from "./agent.js";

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
    throw new Error(`Missing required env var: ${key}`);
  }

  return value;
};

const toolId = process.env.TOOL_ID ?? process.env.HTTP_TOOL_ID;

const agent = new CityBriefingAgent({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: requireEnv("AGENT_PRIVATE_KEY_B64URL"),
  tenantApiKey: requireEnv("TENANT_API_KEY"),
  openAIApiKey: requireEnv("OPENAI_API_KEY"),
  openAIModel: process.env.OPENAI_MODEL,
  ...(toolId ? { toolId } : {}),
  defaultCountry: process.env.DEFAULT_COUNTRY,
  defaultWebhookUrl: process.env.DEFAULT_WEBHOOK_URL,
});

const city = process.env.CITY ?? "San Francisco";
const country = process.env.COUNTRY || undefined;
const webhook = process.env.WEBHOOK_URL || undefined;

const result = await agent.run(city, country, webhook);
console.log(JSON.stringify(result, null, 2));
