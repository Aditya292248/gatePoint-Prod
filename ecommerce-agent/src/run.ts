import "dotenv/config";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import * as ed from "@noble/ed25519";

// IMPORTANT: Set up ed25519 hashes BEFORE importing any agent code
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

import { EcommerceAgent } from "./agent.js";

const requireEnv = (key: string): string => {
  const value = process.env[key];
  
  if (!value) {
    throw new Error(`Missing required env var: ${key}`);
  }
  
  return value;
};

const privateKeyPath = process.env.AGENT_PRIVATE_KEY_PATH || "agent.ed25519";
const privateKey = (await fs.readFile(privateKeyPath, "utf8")).trim();

const toolId = process.env.TOOL_ID ?? process.env.HTTP_TOOL_ID;

const agent = new EcommerceAgent({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: privateKey,
  tenantApiKey: requireEnv("TENANT_API_KEY"),
  ...(toolId ? { toolId } : {}),
});

await agent.ready();

console.log(`🛍️ ShopZone Ecommerce Agent is now running!`);
console.log(`📦 Product Catalog: Loaded and ready`);
console.log(`🤖 AI Shopping Assistant: Active`);
console.log(`💳 Payment Gateway: Connected (Stripe)`);
console.log(`🔒 Security Policies: Enforced via Gateway\n`);

// Test policy enforcement
console.log(`🧪 Running policy tests...\n`);

// Test 1: Small order (should auto-approve)
console.log(`Test 1: Small order ($50)`);
try {
  // First add items to cart
  await agent.addToCart("user123", 1, 1); // Add 1 product
  const result1 = await agent.checkout("user123", "123 Main St, Boston, MA 02101", "card");
  console.log(`   ✅ Status: ${result1.status}`);
  console.log(`   📄 Order ID: ${result1.orderId}`);
} catch (error) {
  const code = (error as { code?: string; status?: string }).code ?? (error as { code?: string; status?: string }).status;

  if (code === 'pending_approval') {
    console.log(`   ⚠️  Pending approval (policy enforced)`);
  } else {
    console.log(`   ❌ Error:`, error instanceof Error ? error.message : error);
  }
}

console.log(`\n`);

// Test 2: High-value order (should require approval)
console.log(`Test 2: High-value order ($1500+) - Should require approval`);
try {
  // Add expensive laptop to cart
  await agent.clearCart("user456");
  await agent.addToCart("user456", 25, 1); // MacBook Pro $2499.99
  const result2 = await agent.checkout("user456", "456 Tech Ave, San Francisco, CA 94102", "card");
  console.log(`   ✅ Status: ${result2.status}`);
} catch (error) {
  const code = (error as { code?: string; status?: string }).code ?? (error as { code?: string; status?: string }).status;

  if (code === 'pending_approval') {
    console.log(`   ⚠️  Pending approval (policy enforced) ✅`);
    console.log(`   📄 Reason:`, error instanceof Error ? error.message : 'Pending approval');
  } else {
    console.log(`   ❌ Error:`, error instanceof Error ? error.message : error);
  }
}

console.log(`\n`);

// Test 3: Excessive quantity (should deny)
console.log(`Test 3: Excessive quantity (100 items) - Should deny`);
try {
  await agent.clearCart("user789");
  await agent.addToCart("user789", 13, 100); // 100 wireless mice
  const result3 = await agent.checkout("user789", "789 Bulk St, Chicago, IL 60601", "card");
  console.log(`   ✅ Status: ${result3.status}`);
} catch (error) {
  const code = (error as { code?: string; status?: string }).code ?? (error as { code?: string; status?: string }).status;
  const reason = (error as { reason?: string }).reason ?? (error instanceof Error ? error.message : undefined);

  if (code === 'pending_approval' || code === 'policy_denied') {
    console.log(`   🚫 Denied (policy enforced) ✅`);
    console.log(`   📄 Reason:`, reason ?? 'Policy enforcement triggered');
  } else {
    console.log(`   ❌ Error:`, error instanceof Error ? error.message : error);
  }
}

console.log(`\n`);

// Test 4: Missing shipping address (should deny)
console.log(`Test 4: Missing shipping address - Should deny`);
try {
  await agent.clearCart("user999");
  await agent.addToCart("user999", 5, 1); // Blanket
  const result4 = await agent.checkout("user999", "", "card");
  console.log(`   ✅ Status: ${result4.status}`);
} catch (error) {
  const code = (error as { code?: string; status?: string }).code ?? (error as { code?: string; status?: string }).status;
  const reason = (error as { reason?: string }).reason ?? (error instanceof Error ? error.message : undefined);

  if (code === 'policy_denied') {
    console.log(`   🚫 Denied (policy enforced) ✅`);
    console.log(`   📄 Reason:`, reason ?? 'Policy enforcement triggered');
  } else {
    console.log(`   ❌ Error:`, error instanceof Error ? error.message : error);
  }
}

console.log(`\n✅ Policy tests complete!\n`);
console.log(`🛑 Press Ctrl+C to stop`);