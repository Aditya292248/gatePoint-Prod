// partner-sdk/examples/with-conduit/ecommerce/demo-server.js
import express from "express";
import bodyParser from "body-parser";
import path from "path";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { createHash } from "node:crypto";
import * as ed from "@noble/ed25519";

// Patch noble to use Node's sha512
ed.hashes.sha512 = (message) => {
  const hash = createHash("sha512");
  if (Array.isArray(message)) {
    for (const chunk of message) hash.update(chunk);
  } else {
    hash.update(message);
  }
  return new Uint8Array(hash.digest());
};

import { EcommerceAgent } from "./agent.js";

dotenv.config({ path: '../../.env' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(bodyParser.json());

// Serve static storefront
app.use(express.static(path.join(__dirname, "static")));

// Simple in-memory catalog
const PRODUCTS = {
  "sku-001": { id: "sku-001", name: "Acme Water Bottle", price_cents: 1999, currency: "usd", description: "Insulated 500ml bottle." },
  "sku-002": { id: "sku-002", name: "Acme Headphones", price_cents: 8999, currency: "usd", description: "Over-ear, noise isolating." },
  "sku-1000": { id: "sku-1000", name: "Enterprise Server", price_cents: 250000, currency: "usd", description: "Expensive — triggers approval." }
};

// Catalog API (so agent can fetch via gateway)
app.get("/api/products/:id", (req, res) => {
  const product = PRODUCTS[req.params.id];
  if (!product) return res.status(404).json({ error: "not_found" });
  res.json(product);
});

// Instantiate agent once
const toolIdOverride = process.env.TOOL_ID;

const agent = new EcommerceAgent({
  baseUrl: process.env.BASE_URL || "http://localhost:3000",
  tenantId: process.env.TENANT_ID || "demo-tenant",
  agentId: process.env.AGENT_ID || "ecommerce-demo",
  agentPrivateKey: process.env.AGENT_PRIVATE_KEY_B64URL || "",
  tenantApiKey: process.env.TENANT_API_KEY || "",
  stripeApiKey: process.env.STRIPE_API_KEY || "sk_test_xxx",
  sendgridApiKey: process.env.SENDGRID_API_KEY,
  insightsWebhookUrl: process.env.INSIGHTS_WEBHOOK_URL,
  defaultCurrency: process.env.DEFAULT_CURRENCY ?? "usd",
  ...(toolIdOverride ? { toolId: toolIdOverride } : {}),
});

// Buy endpoint the storefront calls
app.post("/buy", async (req, res) => {
  try {
    const { productId, buyerEmail } = req.body || {};
    if (!productId || !buyerEmail) {
      return res.status(400).json({ ok: false, error: "missing productId or buyerEmail" });
    }

    const productApiBase = process.env.PRODUCT_API_BASE || `http://localhost:${process.env.DEMO_PORT || 4000}`;
    const result = await agent.buyProduct(productId, buyerEmail, productApiBase, process.env.INSIGHTS_WEBHOOK_URL);
    res.json({ ok: true, result });
  } catch (err) {
    console.error("Buy error:", err);
    res.status(500).json({ ok: false, error: String(err) });
  }
});

// Start
const PORT = Number(process.env.DEMO_PORT || 4000);
app.listen(PORT, () => {
  console.log(`Demo storefront running at http://localhost:${PORT}`);
  console.log(`Open your browser to test the flow.`);
});
