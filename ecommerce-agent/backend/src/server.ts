import "dotenv/config";
import express from "express";
import cors from "cors";
import OpenAI from "openai";
import { Prisma } from "@prisma/client";
const { RefundReason } = Prisma;
import { prisma } from "./db.js";
import { EcommerceService } from "./service.js";
import { registerFunctionProxy } from "conduit/function/auto";

const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : undefined;

registerFunctionProxy(EcommerceService, {
  namespace: "ecommerce.service",
});

const service = new EcommerceService({
  prisma,
  openai,
});

await service.ready();

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

console.log(`\n🛍️ ShopZone Ecommerce Service Backend`);
console.log(`🔌 Running in standalone mode (no external gateway required)`);
console.log(`🛠️  Serving cart, checkout, and refund flows locally\n`);

const getUserId = (req: express.Request): string => {
  const candidate = req.body?.userId || req.query?.userId || req.params?.userId;
  return typeof candidate === "string" && candidate.trim() ? candidate : "guest";
};

app.get("/api/products", async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search : undefined;
    const products = search ? await service.searchProducts(search) : await service.getProducts();
    res.json(products);
  } catch (error) {
    console.error("Failed to fetch products", error);
    res.status(500).json({ error: "Failed to fetch products" });
  }
});

app.get("/api/products/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Invalid product id" });
      return;
    }

    const product = await service.getProductById(id);
    if (!product) {
      res.status(404).json({ error: "Product not found" });
      return;
    }

    res.json(product);
  } catch (error) {
    console.error("Failed to fetch product", error);
    res.status(500).json({ error: "Failed to fetch product" });
  }
});

app.post("/api/ai/query", async (req, res) => {
  try {
    const { query, conversationHistory } = req.body;
    const userId = getUserId(req);

    console.log(`🤖 AI Query from ${userId}: "${query}"`);
    const response = await service.processAIQuery(query, userId, conversationHistory || []);

    if (typeof response === "object" && response !== null && "response" in response) {
      console.log(`✅ Structured response (orders or other data), returning as-is`);
      res.json(response);
      return;
    }

    const lowerQuery = String(query ?? "").toLowerCase();
    let products: any[] = [];

    const nonProductKeywords = [
      "discount",
      "coupon",
      "promo",
      "deal",
      "apply",
      "cart",
      "checkout",
      "order",
      "track",
      "delivery",
      "refund",
      "return",
    ];
    const isNonProductQuery = nonProductKeywords.some((word) => lowerQuery.includes(word));

    if (isNonProductQuery) {
      console.log(`💡 Non-product query detected, skipping product search`);
      res.json({ response });
      return;
    }

    const productTriggerWords = [
      "show",
      "find",
      "looking",
      "want",
      "need",
      "get",
      "recommend",
      "suggest",
      "yes",
      "more",
      "detail",
      "laptop",
      "phone",
      "shoe",
      "headphone",
      "earbud",
      "book",
      "watch",
      "keyboard",
      "mouse",
      "product",
      "item",
      "stuff",
      "thing",
    ];
    const isProductQuery = productTriggerWords.some((word) => lowerQuery.includes(word));

    console.log(`🔍 Is product query? ${isProductQuery}`);

    if (isProductQuery && openai) {
      try {
        const allProducts = await service.getProducts();
        const productCatalog = allProducts.map((p: any) => ({
          id: p.id,
          title: p.title,
          brand: p.brand,
          price: p.price,
          category: p.category,
          description: p.description,
          rating: p.rating,
        }));

        const selectionPrompt = `You are a product search AI. Select products that match the customer's query.

Customer Query: "${query}"

Product Catalog:
${JSON.stringify(productCatalog, null, 2)}

RULES:
1. If query mentions price (under/below/over/above $X):
   - STRICTLY filter by price
   - "under $2000" = ONLY products with price < 2000
   - "below $50" = ONLY products with price < 50

2. If query mentions product type (laptop/shoe/headphone/etc):
   - Select products matching that type
   - "shoes" = Select ALL products with "shoe" in title/description OR brand Nike/SleekFit
   - "laptops" = Select ALL laptop products
   - "headphones" = Select ALL audio products

3. If query mentions BOTH:
   - Apply BOTH filters
   - "laptops under $2000" = laptops AND price < 2000
   - "shoes below $50" = shoes AND price < 50

4. If query is JUST a type (no price):
   - Return ALL products of that type

5. NEVER hallucinate price limits that aren't in the query!

Return JSON:
{
  "selectedProductIds": [array of IDs],
  "reasoning": "brief explanation"
}`;

        const selection = await openai.chat.completions.create({
          model: "gpt-4o-mini",
          messages: [{ role: "user", content: selectionPrompt }],
          response_format: { type: "json_object" },
          max_tokens: 300,
        });

        const result = JSON.parse(selection.choices[0]?.message?.content || "{}");
        console.log(`🤖 OpenAI selected products:`, result);

        if (result.selectedProductIds && result.selectedProductIds.length > 0) {
          products = allProducts
            .filter((p: any) => result.selectedProductIds.includes(p.id))
            .slice(0, 6)
            .map((p: any) => ({
              id: p.id,
              title: p.title,
              brand: p.brand,
              price: p.price,
              originalPrice: p.originalPrice,
              rating: p.rating,
              reviews: p.reviews,
              image: p.imageUrl,
              prime: p.prime,
            }));

          console.log(`✅ OpenAI returned ${products.length} products: ${products.map((p) => p.title).join(", ")}`);
        }
      } catch (error: any) {
        console.error("OpenAI search error:", error.message);
      }
    }

    if (isProductQuery && products.length === 0) {
      console.log(`⚠️  Using fallback search (OpenAI not available)`);
      const allProducts = await service.getProducts();
      let filtered = allProducts;

      const underMatch = lowerQuery.match(/(?:under|below|less than)\s*\$?(\d+)/);
      if (underMatch) {
        const maxPrice = parseInt(underMatch[1], 10);
        filtered = filtered.filter((p: any) => p.price < maxPrice);
      }

      const stopWords = ["show", "me", "find", "get", "looking", "for", "want", "need", "some", "a", "an", "the"];
      const queryWords = lowerQuery.split(/\s+/).filter((word) => word.length > 2 && !stopWords.includes(word));

      if (queryWords.length > 0) {
        filtered = filtered.filter((p: any) => {
          const searchableText = [p.title, p.description, p.brand, p.category].join(" ").toLowerCase();
          return queryWords.some((keyword) => searchableText.includes(keyword));
        });
      }

      filtered = filtered.sort((a: any, b: any) => b.rating - a.rating);

      products = filtered.slice(0, 6).map((p: any) => ({
        id: p.id,
        title: p.title,
        brand: p.brand,
        price: p.price,
        originalPrice: p.originalPrice,
        rating: p.rating,
        reviews: p.reviews,
        image: p.imageUrl,
        prime: p.prime,
      }));

      console.log(`📦 Fallback search returned ${products.length} products`);
    }

    res.json({ response, products });
  } catch (error: any) {
    console.error(`❌ AI query error:`, error.message);
    res.status(500).json({ error: "AI query failed" });
  }
});

app.get("/api/cart/discount", async (req, res) => {
  try {
    const userId = getUserId(req);
    console.log(`📊 Fetching discount for user: ${userId}`);
    const discount = service.getActiveDiscount(userId);
    console.log(`📊 Active discount:`, discount);
    res.json({ discount });
  } catch (error: any) {
    console.error("Error fetching discount:", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/cart/:userId", async (req, res) => {
  try {
    const cart = await service.getCart(req.params.userId);
    res.json(cart);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch cart" });
  }
});

app.post("/api/cart/add", async (req, res) => {
  try {
    const { userId, productId, quantity } = req.body;
    await service.addToCart(userId, productId, quantity);
    const cart = await service.getCart(userId);
    res.json({ success: true, cart });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

app.put("/api/cart/update", async (req, res) => {
  try {
    const { userId, productId, quantity } = req.body;
    await service.updateCartItem(userId, productId, quantity);
    const cart = await service.getCart(userId);
    res.json({ success: true, cart });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

app.delete("/api/cart/remove", async (req, res) => {
  try {
    const { userId, productId } = req.body;
    await service.removeFromCart(userId, productId);
    const cart = await service.getCart(userId);
    res.json({ success: true, cart });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

app.delete("/api/cart/clear", async (req, res) => {
  try {
    const { userId } = req.body;
    if (!userId) {
      res.status(400).json({ error: "userId is required" });
      return;
    }

    await service.clearCart(userId);
    res.status(204).end();
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/discount/apply", async (req, res) => {
  try {
    const { userId, percent } = req.body;
    const result = await service.applyDiscount(userId, Number(percent));
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/checkout", async (req, res) => {
  try {
    const { userId, shippingAddress, paymentMethod } = req.body;

    console.log(`💳 Checkout request from ${userId} - Address: ${shippingAddress}`);
    const order = await service.checkout(userId, shippingAddress, paymentMethod);

    console.log(`✅ Order ${order.orderNumber} created - Total: $${order.totalAmount.toFixed(2)}`);
    res.json({ success: true, order });
  } catch (error) {
    console.error(`❌ Checkout error:`, error instanceof Error ? error.message : error);
    res.status(400).json({ success: false, error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/orders/:userId", async (req, res) => {
  try {
    const orders = await service.getUserOrders(req.params.userId);
    res.json(orders);
  } catch (error: any) {
    console.error(`❌ Get orders error:`, error.message);
    res.status(500).json({ error: "Failed to fetch orders" });
  }
});

app.post("/api/refund", async (req, res) => {
  try {
    const { orderId, reason, userId } = req.body;

    console.log(`💰 Refund request for order ${orderId} from ${userId}`);
    const refund = await service.requestRefund(orderId, RefundReason.CHANGED_MIND, reason);

    console.log(`✅ Refund processed: ${refund.status}`);
    res.json(refund);
  } catch (error) {
    console.error(`❌ Refund error:`, error instanceof Error ? error.message : error);
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/admin/orders", async (_req, res) => {
  try {
    const orders = await service.getAllOrders();
    res.json(orders);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

app.put("/api/admin/orders/:orderId/status", async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status } = req.body;

    const updatedOrder = await service.updateOrderStatus(orderId, status);
    res.json(updatedOrder);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 API Server running on http://localhost:${PORT}`);
  console.log(`📦 Products: 28 items loaded`);
  console.log(`🛒  Agent endpoints ready for storefront integration`);
  console.log(`\n🌐 Connect your website to: http://localhost:${PORT}/api`);
  console.log(`👑 Admin Dashboard: Access via app`);
  console.log(`🛑 Press Ctrl+C to stop\n`);
});
