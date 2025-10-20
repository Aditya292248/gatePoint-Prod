import "dotenv/config";
import OpenAI from "openai";
import { prisma } from "./db.js";
import { EcommerceAgent } from "./agent.js";

async function main() {
  const openai = process.env.OPENAI_API_KEY
    ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
    : undefined;

  const agent = new EcommerceAgent({ prisma, openai });
  await agent.ready();

  if (!process.env.ECOMMERCE_DATABASE_URL) {
    console.log("⚠️  ECOMMERCE_DATABASE_URL is not set. Skipping database connectivity check.");
    return;
  }

  const productCount = await prisma.product.count();
  console.log(`🛍️  Ecommerce agent initialized with ${productCount} products`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
