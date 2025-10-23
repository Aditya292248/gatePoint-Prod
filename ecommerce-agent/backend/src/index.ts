import "dotenv/config";
import { EcommerceAgent } from "./agent.js";

async function main() {
  const baseUrl = process.env.ECOMMERCE_API_URL || process.env.ECOMMERCE_AGENT_BASE_URL;
  const target = baseUrl || "http://localhost:3001";
  const agent = new EcommerceAgent({ baseUrl });

  try {
    const products = await agent.listProducts();
    const count = Array.isArray(products) ? products.length : 0;
    console.log(`🛍️  Connected to ecommerce service at ${target}`);
    console.log(`📦  Retrieved ${count} product(s)`);
  } catch (error) {
    console.error(
      `⚠️  Unable to reach ecommerce service at ${target}. Start the API server with \`npm run backend:server\` (from the ecommerce-agent directory) or \`npm run server\` inside \`backend/\`.`
    );
    console.error(error instanceof Error ? error.message : error);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
