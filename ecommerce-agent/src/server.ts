import "dotenv/config";
import express from "express";
import cors from "cors";
import OpenAI from "openai";
import { RefundReason } from "@prisma/client";
import { prisma } from "./db.js";
import { EcommerceAgent } from "./agent.js";

// Initialize OpenAI for smart search
const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : undefined;

const agent = new EcommerceAgent({
  prisma,
  openai,
});

await agent.ready();

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());

console.log(`\n🛍️ ShopZone Ecommerce Agent Backend`);
console.log(`🔌 Running in standalone mode (no external gateway required)`);
console.log(`🛡️  Checkout and refund policies enforced locally\n`);

// Helper to get user ID from request
const getUserId = (req: express.Request): string => {
  return req.body.userId || req.query.userId || req.params.userId || 'guest';
};

// AI Query endpoint
app.post('/api/ai/query', async (req, res) => {
  try {
    const { query, conversationHistory } = req.body;
    const userId = getUserId(req);
    
    console.log(`🤖 AI Query from ${userId}: "${query}"`);
    const response = await agent.processAIQuery(query, userId, conversationHistory || []);
    
    // If response is already structured (has orders/products), return it as-is
    if (typeof response === 'object' && response !== null && 'response' in response) {
      console.log(`✅ Structured response (orders or other data), returning as-is`);
      res.json(response);
      return;
    }
    
    // Use OpenAI to intelligently extract search criteria for product queries
    const lowerQuery = query.toLowerCase();
    let products = [];
    
    // Skip product search if it's a discount, cart, order, or other non-product query
    const nonProductKeywords = ['discount', 'coupon', 'promo', 'deal', 'apply', 'cart', 'checkout', 
                                 'order', 'track', 'delivery', 'refund', 'return'];
    const isNonProductQuery = nonProductKeywords.some(word => lowerQuery.includes(word));
    
    if (isNonProductQuery) {
      console.log(`💡 Non-product query detected, skipping product search`);
      res.json({ response });
      return;
    }
    
    // Check if query is asking for products (be very liberal)
    const productTriggerWords = ['show', 'find', 'looking', 'want', 'need', 'get', 'recommend', 'suggest', 
                                  'yes', 'more', 'detail', 'laptop', 'phone', 'shoe', 'headphone', 'earbud',
                                  'book', 'watch', 'keyboard', 'mouse', 'product', 'item', 'stuff', 'thing'];
    const isProductQuery = productTriggerWords.some(word => lowerQuery.includes(word));
    
    console.log(`🔍 Is product query? ${isProductQuery}`);
    
    if (isProductQuery && openai) {
      try {
        // Let OpenAI do ALL the work - give it the full catalog and let it choose!
        const allProducts = await agent.getProducts();
        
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
   - "laptops" = Select ALL products with laptop/MacBook/Dell
   - "headphones" = Select ALL audio products
   
3. If query mentions BOTH:
   - Apply BOTH filters
   - "laptops under $2000" = laptops AND price < 2000
   - "shoes below $50" = shoes AND price < 50
   
4. If query is JUST a type (no price):
   - Return ALL products of that type
   - "show me shoes" = return BOTH shoe products (id: 2 and 28)
   - "show me laptops" = return BOTH laptop products (id: 25 and 26)

5. NEVER hallucinate price limits that aren't in the query!

Return JSON:
{
  "selectedProductIds": [array of IDs],
  "reasoning": "brief explanation"
}`;

        const selection = await openai.chat.completions.create({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: selectionPrompt }],
          response_format: { type: 'json_object' },
          max_tokens: 300,
        });

        const result = JSON.parse(selection.choices[0]?.message?.content || '{}');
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
          
          console.log(`✅ OpenAI returned ${products.length} products: ${products.map(p => p.title).join(', ')}`);
        }
      } catch (error: any) {
        console.error('OpenAI search error:', error.message);
        // Fall back to simple search
      }
    }
    
    // Fallback: Simple keyword search if OpenAI not available or failed
    if (isProductQuery && products.length === 0) {
      console.log(`⚠️  Using fallback search (OpenAI not available)`);
      const allProducts = await agent.getProducts();
      let filtered = allProducts;
      
      // Extract price filters with regex
      const underMatch = lowerQuery.match(/(?:under|below|less than)\s*\$?(\d+)/);
      if (underMatch) {
        const maxPrice = parseInt(underMatch[1]);
        filtered = filtered.filter((p: any) => p.price < maxPrice);
      }
      
      // Simple keyword search
      const stopWords = ['show', 'me', 'find', 'get', 'looking', 'for', 'want', 'need', 'some', 'a', 'an', 'the'];
      const queryWords = lowerQuery.split(/\s+/).filter(word => word.length > 2 && !stopWords.includes(word));
      
      if (queryWords.length > 0) {
        filtered = filtered.filter((p: any) => {
          const searchableText = [p.title, p.description, p.brand, p.category].join(' ').toLowerCase();
          return queryWords.some(keyword => searchableText.includes(keyword));
        });
      }
      
      // Sort by rating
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
    res.status(500).json({ error: 'AI query failed' });
  }
});

// Get active discount (MUST be before /api/cart/:userId to avoid route conflict)
app.get('/api/cart/discount', async (req, res) => {
  try {
    const userId = getUserId(req);
    console.log(`📊 Fetching discount for user: ${userId}`);
    const discount = agent.getActiveDiscount(userId);
    console.log(`📊 Active discount:`, discount);
    res.json({ discount });
  } catch (error: any) {
    console.error('Error fetching discount:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get cart
app.get('/api/cart/:userId', async (req, res) => {
  try {
    const cart = await agent.getCart(req.params.userId);
    res.json(cart);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch cart' });
  }
});

// Add to cart
app.post('/api/cart/add', async (req, res) => {
  try {
    const { userId, productId, quantity } = req.body;
    await agent.addToCart(userId, productId, quantity);
    const cart = await agent.getCart(userId);
    res.json({ success: true, cart });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// Update cart item
app.put('/api/cart/update', async (req, res) => {
  try {
    const { userId, productId, quantity } = req.body;
    await agent.updateCartItem(userId, productId, quantity);
    const cart = await agent.getCart(userId);
    res.json({ success: true, cart });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// Remove from cart
app.delete('/api/cart/remove', async (req, res) => {
  try {
    const { userId, productId } = req.body;
    await agent.removeFromCart(userId, productId);
    const cart = await agent.getCart(userId);
    res.json({ success: true, cart });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// Checkout with local policy enforcement
app.post('/api/checkout', async (req, res) => {
  try {
    const { userId, shippingAddress, paymentMethod } = req.body;
    
    console.log(`💳 Checkout request from ${userId} - Address: ${shippingAddress}`);
    const order = await agent.checkout(userId, shippingAddress, paymentMethod);
    
    console.log(`✅ Order ${order.orderNumber} created - Total: $${order.totalAmount.toFixed(2)}`);
    res.json({ success: true, order });
  } catch (error) {
    const code = (error as { code?: string; status?: string }).code ?? (error as { code?: string; status?: string }).status;

    if (code === 'pending_approval') {
      console.log(`⚠️  Order requires approval (policy enforced)`);
      return res.status(423).json({
        success: false,
        pendingApproval: true,
        message: error instanceof Error ? error.message : 'Order requires manager approval'
      });
    }

    if (code === 'policy_denied') {
      console.log(`🚫 Order denied by policy`);
      return res.status(403).json({
        success: false,
        denied: true,
        message:
          (error as { reason?: string }).reason ??
          (error instanceof Error ? error.message : 'Order denied by policy')
      });
    }

    console.error(`❌ Checkout error:`, error instanceof Error ? error.message : error);
    res.status(400).json({ success: false, error: error instanceof Error ? error.message : String(error) });
  }
});

// Get user's orders
app.get('/api/orders/:userId', async (req, res) => {
  try {
    const orders = await agent.getUserOrders(req.params.userId);
    res.json(orders);
  } catch (error: any) {
    console.error(`❌ Get orders error:`, error.message);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

// Request refund
app.post('/api/refund', async (req, res) => {
  try {
    const { orderId, reason, userId } = req.body;
    
    console.log(`💰 Refund request for order ${orderId} from ${userId}`);
    const refund = await agent.requestRefund(orderId, RefundReason.CHANGED_MIND, reason);
    
    console.log(`✅ Refund processed: ${refund.status}`);
    res.json(refund);
  } catch (error) {
    const code = (error as { code?: string; status?: string }).code ?? (error as { code?: string; status?: string }).status;

    if (code === 'pending_approval') {
      console.log(`⚠️  Refund requires approval`);
      return res.status(423).json({
        status: 'pending_approval',
        message: error instanceof Error ? error.message : 'Refund requires manager approval'
      });
    }

    if (code === 'policy_denied') {
      console.log(`🚫 Refund denied by policy`);
      return res.status(403).json({
        status: 'denied',
        policyReason:
          (error as { reason?: string }).reason ??
          (error instanceof Error ? error.message : 'Refund denied by policy')
      });
    }

    console.error(`❌ Refund error:`, error instanceof Error ? error.message : error);
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

// Admin endpoints
app.get('/api/admin/orders', async (req, res) => {
  try {
    const orders = await agent.getAllOrders();
    res.json(orders);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

app.put('/api/admin/orders/:orderId/status', async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status } = req.body;
    
    const updatedOrder = await agent.updateOrderStatus(orderId, status);
    res.json(updatedOrder);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 API Server running on http://localhost:${PORT}`);
  console.log(`📦 Products: 28 items loaded`);
  console.log(`🛡️  Local checkout and refund safeguards active`);
  console.log(`\n🌐 Connect your website to: http://localhost:${PORT}/api`);
  console.log(`👑 Admin Dashboard: Access via app`);
  console.log(`🛑 Press Ctrl+C to stop\n`);
});

