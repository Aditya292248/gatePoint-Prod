// partner-sdk/examples/with-conduit/ecommerce/run.ts
import "../../../load-env.ts";
import { createHash } from "node:crypto";
import * as ed from "@noble/ed25519";

// Patch noble to use Node's sha512
ed.hashes.sha512 = (message: Uint8Array | Uint8Array[]) => {
  const hash = createHash("sha512");
  if (Array.isArray(message)) {
    for (const chunk of message) hash.update(chunk);
  } else {
    hash.update(message);
  }
  return new Uint8Array(hash.digest());
};

import { EcommerceAgent } from "./agent.js";

const requireEnv = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing env var: ${k}`);
  return v;
};

const toolIdOverride = process.env.TOOL_ID;

const agent = new EcommerceAgent({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: requireEnv("AGENT_PRIVATE_KEY_B64URL"),
  tenantApiKey: requireEnv("TENANT_API_KEY"),
  stripeApiKey: requireEnv("STRIPE_API_KEY"),         // sk_test_...
  sendgridApiKey: process.env.SENDGRID_API_KEY,       // optional
  insightsWebhookUrl: process.env.INSIGHTS_WEBHOOK_URL,
  defaultCurrency: process.env.DEFAULT_CURRENCY ?? "usd",
  ...(toolIdOverride ? { toolId: toolIdOverride } : {}),
});

const productId = process.env.PRODUCT_ID ?? "sku-001";
const buyerEmail = process.env.BUYER_EMAIL ?? "buyer@example.com";
const productApiBase = process.env.PRODUCT_API_BASE ?? "http://localhost:4000";
const insightsUrl = process.env.INSIGHTS_WEBHOOK_URL || undefined;

const result = await agent.buyProduct(productId, buyerEmail, productApiBase, insightsUrl);
console.log(JSON.stringify(result, null, 2));
