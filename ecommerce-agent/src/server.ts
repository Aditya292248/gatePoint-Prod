import "dotenv/config";
import { createHash, createHmac } from "node:crypto";
import { promises as fs } from "node:fs";
import * as ed from "@noble/ed25519";
import express from "express";
import cors from "cors";
import { prisma } from "./db.js";
import OpenAI from "openai";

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

// Initialize OpenAI for smart search
const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : undefined;

const agent = new EcommerceAgent({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: privateKey,
  tenantApiKey: requireEnv("TENANT_API_KEY"),
  ...(toolId ? { toolId } : {}),
  prisma,
  openai,
  autoRegister: true,
  autoIssueCertificate: true,
});

await agent.ready();

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());

// Mock API endpoints for Gateway to call (so calls succeed instead of 502)
app.post('/mock/cart/add', (req, res) => {
  res.json({ success: true, message: 'Cart operation logged' });
});

app.put('/mock/cart/update', (req, res) => {
  res.json({ success: true, message: 'Cart update logged' });
});

app.delete('/mock/cart/remove', (req, res) => {
  res.json({ success: true, message: 'Cart remove logged' });
});

app.post('/mock/ai/query', (req, res) => {
  res.json({ success: true, message: 'AI query logged' });
});

console.log(`\n🛍️ ShopZone Ecommerce Agent Backend`);
console.log(`📦 Connected to Conduit Gateway for policy enforcement`);
console.log(`🛡️  All checkout operations protected by policies\n`);

// Helper to get user ID from request
const getUserId = (req: express.Request): string => {
  return req.body.userId || req.query.userId || req.params.userId || 'guest';
};

// AI Query - Connected to Conduit agent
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

// Checkout - This goes through Conduit Gateway with policy enforcement!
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
    const refund = await agent.requestRefund(orderId, 'CHANGED_MIND', reason);
    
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

// Mock checkout endpoint for Gateway to call (replaces Stripe)
app.post('/mock/checkout/process', (req, res) => {
  // This is a mock endpoint that the Gateway calls
  // The Gateway enforces all policies before this is reached
  // If we get here, the Gateway has approved the checkout
  res.json({
    status: 'success',
    message: 'Payment processed successfully',
    transactionId: `txn_${Date.now()}`,
  });
});

// Mock discount endpoint for Gateway to call
app.post('/mock/discount/apply', (req, res) => {
  // This is a mock endpoint that the Gateway calls
  // The Gateway enforces discount policies before this is reached
  // If we get here, the Gateway has approved the discount
  res.json({
    status: 'success',
    message: 'Discount approved',
    discountId: `disc_${Date.now()}`,
  });
});

// Webhook endpoint for Gateway notifications
app.post('/api/webhooks/gateway', async (req, res) => {
  try {
    // Gateway sends: { event, timestamp, data: { toolCallId, toolId, status, args, ... } }
    const { event, timestamp, data } = req.body;
    
    console.log(`\n🔔 Gateway Webhook Received`);
    console.log(`   Event: ${event}`);
    console.log(`   Event Type: ${typeof event}`);
    console.log(`   Timestamp: ${timestamp}`);
    console.log(`   Tool Call ID: ${data?.toolCallId}`);
    console.log(`   Tool ID: ${data?.toolId}`);
    console.log(`   Status: ${data?.status}`);
    console.log(`   Args:`, data?.args);
    console.log(`   Full body:`, JSON.stringify(req.body, null, 2));
    
    // Verify webhook signature if WEBHOOK_SECRET is configured
    if (process.env.WEBHOOK_SECRET) {
      const signature = req.headers['x-webhook-signature'];
      if (!signature) {
        console.error('❌ Missing webhook signature');
        return res.status(401).json({ error: 'Missing signature' });
      }
      
      const expectedSignature = createHmac('sha256', process.env.WEBHOOK_SECRET)
        .update(JSON.stringify(req.body))
        .digest('hex');
      
      if (signature !== expectedSignature) {
        console.error('❌ Invalid webhook signature');
        return res.status(401).json({ error: 'Invalid signature' });
      }
      
      console.log('✅ Webhook signature verified');
    }
    
    console.log(`\n🔍 About to check event type...`);
    console.log(`🔍 Event value: "${event}"`);
    console.log(`🔍 Checking: event === 'approval.approved' = ${event === 'approval.approved'}`);
    console.log(`🔍 Checking: event === 'approval.denied' = ${event === 'approval.denied'}`);
    
    // Handle approval/denial events
    if (event === 'approval.approved' || event === 'approval.denied') {
      console.log(`\n✅ EVENT MATCHED! Processing ${event}`);
      const isApproved = event === 'approval.approved';
      const toolId = data?.toolId;
      const args = data?.args;
      
      console.log(`🔍 Processing ${event} event`);
      console.log(`🔍 Tool ID: ${toolId}`);
      console.log(`🔍 URL: ${args?.url}`);
      
      // Handle checkout approvals - check URL regardless of toolId
      if (args?.url?.includes('/checkout/process')) {
        // Order number is in both payload and meta
        const orderNumber = args?.payload?.orderNumber || args?.meta?.order_number;
        console.log(`🔍 Found checkout approval, order number: ${orderNumber}`);
        
        if (orderNumber) {
          if (isApproved) {
            await agent.handleCheckoutWebhook(orderNumber, 'SUCCEEDED', data);
            console.log(`✅ Checkout approved for ${orderNumber}`);
          } else {
            await agent.handleCheckoutWebhook(orderNumber, 'FAILED', data);
            console.log(`❌ Checkout denied for ${orderNumber}`);
          }
        } else {
          console.error('❌ No order number found in webhook data');
        }
      }
      // Handle refund approvals
      else if (args?.url?.includes('/v1/refunds')) {
        // Order number is in the meta field (sent separately from args)
        const orderNumber = data?.meta?.order_id;
        console.log(`🔍 Found refund approval, order number: ${orderNumber}`);
        
        if (orderNumber) {
          if (isApproved) {
            await agent.handleRefundWebhook(orderNumber, 'SUCCEEDED', data);
            console.log(`✅ Refund approved for ${orderNumber}`);
          } else {
            await agent.handleRefundWebhook(orderNumber, 'FAILED', data);
            console.log(`❌ Refund denied for ${orderNumber}`);
          }
        }
      } else {
        console.log(`⚠️  Unknown webhook type - URL: ${args?.url}`);
      }
    }
    
    res.json({ received: true, processed: true });
  } catch (error: any) {
    console.error('❌ Webhook error:', error);
    res.status(500).json({ error: error.message });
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
  console.log(`🛡️  All operations protected by Conduit policies`);
  console.log(`\n🌐 Connect your website to: http://localhost:${PORT}/api`);
  console.log(`👑 Admin Dashboard: Access via app`);
  console.log(`🛑 Press Ctrl+C to stop\n`);
});

