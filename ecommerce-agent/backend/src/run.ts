import "dotenv/config";
import { EcommerceAgent } from "./agent.js";

const baseUrl = process.env.ECOMMERCE_API_URL || process.env.ECOMMERCE_AGENT_BASE_URL;
const target = baseUrl || "http://localhost:3001";
const agent = new EcommerceAgent({ baseUrl });

console.log(`🛍️ ShopZone Ecommerce Agent client`);
console.log(`🌐 Target service: ${target}`);
console.log(`🧪 Running demo interactions over HTTP...\n`);

const demoUser = "demo-user";

async function runDemo() {
  await agent.clearCart(demoUser).catch(() => {});
  await agent.addToCart(demoUser, 1, 1);
  await agent.addToCart(demoUser, 2, 2);

  const cartResponse = await agent.getCart(demoUser);
  console.log(`🛒 Cart for ${demoUser}:`);
  (cartResponse || []).forEach((item: any) => {
    console.log(`   • ${item.title} x${item.quantity} - $${(item.price * item.quantity).toFixed(2)}`);
  });

  const discount = await agent.applyDiscount(demoUser, 15);
  if (discount?.message) {
    console.log(`\n${discount.message}`);
  }

  const orderResponse = await agent.checkout(demoUser, "123 Demo Street, Springfield, USA", "card");
  const order = orderResponse?.order ?? orderResponse;
  if (!order) {
    console.log("❌ Checkout response did not include an order");
    return;
  }

  console.log(`\n✅ Order ${order.orderNumber} confirmed for ${demoUser} (Total: $${Number(order.totalAmount).toFixed(2)})`);

  const refund = await agent.requestRefund(order.id, "Changed my mind", demoUser);
  if (refund?.status) {
    console.log(`💸 Refund processed with status ${refund.status}`);
  }

  console.log(`\n✅ Demo complete! Press Ctrl+C to stop.`);
}

runDemo().catch((error) => {
  console.error("❌ Demo failed:", error instanceof Error ? error.message : error);
  console.error(
    "Ensure the ecommerce API server is running with `npm run backend:server` (from the ecommerce-agent directory) or `npm run server` inside `backend/`."
  );
  process.exit(1);
});
