import "dotenv/config";
import OpenAI from "openai";
import { RefundReason } from "@prisma/client";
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
console.log(`🧪 Running demo interactions...\n`);

const demoUser = "demo-user";

// Clean slate and build a cart
await agent.clearCart(demoUser);
await agent.addToCart(demoUser, 1, 1);
await agent.addToCart(demoUser, 2, 2);

const cart = await agent.getCart(demoUser);
console.log(`🛒 Cart for ${demoUser}:`);
cart.forEach(item => {
  console.log(`   • ${item.title} x${item.quantity} - $${(item.price * item.quantity).toFixed(2)}`);
});

// Try a discount
const discount = await agent.applyDiscount(demoUser, 15);
console.log(`\n${discount.message}`);

// Checkout the cart
const order = await agent.checkout(demoUser, "123 Demo Street, Springfield, USA", "card");
console.log(`\n✅ Order ${order.orderNumber} confirmed for ${demoUser} (Total: $${order.totalAmount.toFixed(2)})`);

// Request a refund to verify that flow works end-to-end
const refund = await agent.requestRefund(order.id, RefundReason.CHANGED_MIND, "Changed my mind after purchase");
console.log(`💸 Refund processed with status ${refund.status}`);

console.log(`\n✅ Demo complete! Press Ctrl+C to stop.`);