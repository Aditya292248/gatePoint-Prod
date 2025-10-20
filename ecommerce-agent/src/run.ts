import "dotenv/config";
import OpenAI from "openai";
import { prisma } from "./db.js";
import { EcommerceAgent } from "./agent.js";

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : undefined;

const agent = new EcommerceAgent({ prisma, openai });
await agent.ready();

console.log(`🛍️ ShopZone Ecommerce Agent is now running!`);
console.log(`📦 Product Catalog: Loaded and ready`);
console.log(`🤖 AI Shopping Assistant: Active`);
console.log(`💳 Payment processing: simulated locally`);
console.log(`🔒 Security policies: enforced directly by the agent\n`);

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