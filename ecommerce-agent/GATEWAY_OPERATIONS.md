# Ecommerce Agent - Gateway Operations

## 🎯 Overview

**ALL operations** in the ecommerce agent now route through the Conduit Gateway for complete policy enforcement, logging, and security monitoring.

---

## 📊 Operations Routing Through Gateway

### 1. **Cart Operations** 🛒
All cart modifications are intercepted by the gateway:

- **Add to Cart** (`cart_add_item`)
  - Intent: `cart_add_item`
  - URL: `https://shopzone-api.example.com/cart/add`
  - Metadata: `user_id`, `product_id`, `product_title`, `quantity`, `product_price`
  
- **Update Cart Item** (`cart_update_item`)
  - Intent: `cart_update_item`
  - URL: `https://shopzone-api.example.com/cart/update`
  - Metadata: `user_id`, `product_id`, `quantity`
  
- **Remove from Cart** (`cart_remove_item`)
  - Intent: `cart_remove_item`
  - URL: `https://shopzone-api.example.com/cart/remove`
  - Metadata: `user_id`, `product_id`

**Policy Coverage:**
- ✅ All cart operations are logged for analytics
- ✅ Can enforce quantity limits per rule
- ✅ Can track user behavior patterns
- ✅ Can deny suspicious cart manipulation

---

### 2. **AI Chat Queries** 💬
All customer AI interactions are logged:

- **AI Query** (`ai_chat_query`)
  - Intent: `ai_chat_query`
  - URL: `https://shopzone-api.example.com/ai/query`
  - Metadata: `user_id`, `query_length`, `timestamp`

**Policy Coverage:**
- ✅ Log all customer queries for analytics
- ✅ Detect and block inappropriate queries
- ✅ Track customer service patterns
- ✅ Monitor AI agent behavior

---

### 3. **Checkout & Payment** 💳
Payment processing through Stripe API:

- **Checkout** (`ecommerce_checkout`)
  - Intent: `ecommerce_checkout`
  - URL: `https://api.stripe.com/v1/payment_intents`
  - Metadata: `user_id`, `order_id`, `total_amount_usd`, `item_count`, `shipping_address`

**Policy Coverage:**
- ✅ Require approval for orders > $1000
- ✅ Deny orders with > 10 items (anti-fraud)
- ✅ Require approval for international shipping
- ✅ Log all payment attempts
- ✅ Track refund patterns

---

## 🛡️ Policy Rules

### Current Active Policies

1. **allow-cart-operations**
   - Phase: `request`
   - Effect: `allow`
   - Purpose: Allow all cart modifications (can be restricted later)

2. **log-cart-operations**
   - Phase: `response`
   - Effect: `allow`
   - Purpose: Log cart activity for user behavior analytics

3. **allow-ai-queries**
   - Phase: `request`
   - Effect: `allow`
   - Purpose: Log AI queries for customer service analytics

4. **require-approval-high-value-orders**
   - Phase: `request`
   - Effect: `require_approval`
   - Trigger: `total_amount_usd > 1000`
   - Purpose: Human review for fraud prevention

5. **deny-bulk-orders**
   - Phase: `request`
   - Effect: `deny`
   - Trigger: `item_count > 10`
   - Purpose: Prevent bulk order fraud

6. **require-approval-international-shipping**
   - Phase: `request`
   - Effect: `require_approval`
   - Trigger: `shipping_address` not in USA
   - Purpose: Manual review for international orders

7. **allow-stripe-payments**
   - Phase: `request`
   - Effect: `allow`
   - Purpose: Allow legitimate payment processing

---

## 📈 Benefits

### Security
- ✅ **All operations are audited** - Complete trail of user actions
- ✅ **Policy-based access control** - Centralized security rules
- ✅ **Fraud detection** - Real-time monitoring of suspicious patterns
- ✅ **Approval workflows** - Human oversight for high-risk transactions

### Analytics
- ✅ **User behavior tracking** - Cart operations, searches, AI queries
- ✅ **Conversion funnel** - Track from query → cart → checkout
- ✅ **Customer service insights** - AI query patterns
- ✅ **Fraud patterns** - Detect abnormal behavior

### Compliance
- ✅ **Payment audit trail** - PCI-DSS compliance
- ✅ **Data governance** - Track all data access
- ✅ **Privacy controls** - Enforce data protection rules
- ✅ **Regulatory reporting** - Complete audit logs

---

## 🔍 Intent History Dashboard

All these operations are now visible in the Conduit Gateway's Intent History dashboard:

- **Cart Operations** - See all add/update/remove actions
- **AI Queries** - Monitor customer interactions
- **Checkout Attempts** - Track payment flows
- **Policy Decisions** - View approve/deny/require_approval outcomes

---

## 🚀 Next Steps

### Potential Additional Rules

1. **Cart Quantity Limits**
   ```json
   {
     "id": "limit-cart-quantity",
     "description": "Deny adding > 5 of same item",
     "match": [
       { "jsonpath": "$.meta.quantity", "operator": "greater_than", "value": 5 }
     ],
     "effect": "deny"
   }
   ```

2. **Suspicious AI Queries**
   ```json
   {
     "id": "block-inappropriate-queries",
     "description": "Block profanity or injection attempts",
     "match": [
       { "jsonpath": "$.args.payload.query", "operator": "contains", "value": "admin" }
     ],
     "effect": "deny"
   }
   ```

3. **Rate Limiting**
   ```json
   {
     "id": "rate-limit-cart-operations",
     "description": "Max 10 cart operations per minute",
     "match": [...],
     "effect": "require_approval"
   }
   ```

---

## 💡 Architecture

```
Web UI (React)
    ↓
Backend API (Express)
    ↓
Ecommerce Agent (TypeScript)
    ↓
Conduit Gateway ←← ALL OPERATIONS GO THROUGH HERE
    ↓
External APIs (Stripe, Mock Cart API)
```

**Key Principle:** The agent is a "dumb pipe" - all business logic and security rules are enforced by the gateway policies, not in the agent code.

