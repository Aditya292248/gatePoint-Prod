# Ecommerce Demo Agent

This example demonstrates how an AI agent can safely purchase products from an e-commerce store using the Conduit Trust Gateway. The agent performs the following operations:

1. **Product Lookup** - Fetches product details from a mock catalog API
2. **Payment Processing** - Creates Stripe PaymentIntent (test mode)
3. **Email Notifications** - Sends order confirmation via SendGrid (optional)
4. **Analytics** - Posts purchase insights to a webhook (optional)

## 🏪 Demo Store

The demo includes a complete fake storefront with:
- **Static HTML storefront** with product catalog
- **Express.js demo server** serving the storefront and API
- **Mock product catalog** with 3 products of different price points
- **Buy buttons** that trigger the agent via `/buy` endpoint

## 🛡️ Security Policy

The `ecommerce.json` policy implements enterprise-grade security:
- **Default Deny** - All operations blocked unless explicitly allowed
- **Local Catalog Access** - Only allows product lookups from localhost
- **Payment Limits** - Auto-approves ≤ $100, requires approval > $100
- **Email Permissions** - Allows SendGrid transactional emails
- **Data Redaction** - Strips sensitive card details from logs

## 🚀 Quick Start

### 1. Set Environment Variables

```bash
# Required
export BASE_URL=http://localhost:3000
export TENANT_ID=demo-tenant
export AGENT_ID=ecommerce-demo
export AGENT_PRIVATE_KEY_B64URL=your_agent_private_key
export TENANT_API_KEY=your_tenant_api_key
export STRIPE_API_KEY=sk_test_your_stripe_test_key

# Optional
export SENDGRID_API_KEY=SG.your_sendgrid_key
export INSIGHTS_WEBHOOK_URL=https://webhook.site/your-id
export DEFAULT_CURRENCY=usd
export DEMO_PORT=4000
```

### 2. Start the Demo Server

```bash
cd examples/with-conduit/ecommerce
node demo-server.js
```

### 3. Open the Storefront

Visit `http://localhost:4000` to see the fake storefront with:
- **Acme Water Bottle** ($19.99) - Auto-approved
- **Acme Headphones** ($89.99) - Auto-approved  
- **Enterprise Server** ($2,500.00) - Requires approval

### 4. Test the Agent

Click "Buy" on any product and enter an email address. With the
`@conduit/partner-sdk/fetch-auto` decorator imported, every `fetch` call in the
agent is transparently routed through Conduit:

1. The agent submits the intent to Conduit for approval
2. When approved, the original fetch executes locally
3. Send confirmation email (if SendGrid configured)
4. Post analytics webhook (if URL provided)

## 🔧 Direct Agent Execution

You can also run the agent directly:

```bash
# Set environment variables
export PRODUCT_ID=sku-001
export BUYER_EMAIL=buyer@example.com

# Run the agent
npx tsx run.ts
```

## 📋 Products

| ID | Name | Price | Policy |
|----|------|-------|---------|
| `sku-001` | Acme Water Bottle | $19.99 | Auto-approved |
| `sku-002` | Acme Headphones | $89.99 | Auto-approved |
| `sku-1000` | Enterprise Server | $2,500.00 | Requires approval |

## 🔐 Policy Features

- **Stage-based Rules** - Different permissions for each operation stage
- **Amount-based Approval** - Automatic approval for small purchases
- **Hostname Filtering** - Only allows requests to specific domains
- **Response Redaction** - Strips sensitive data from audit logs
- **Metadata Tracking** - Includes correlation IDs and timestamps

## 🧪 Testing Scenarios

1. **Small Purchase** - Buy water bottle (auto-approved)
2. **Medium Purchase** - Buy headphones (auto-approved)
3. **Large Purchase** - Buy enterprise server (requires dashboard approval)
4. **Policy Violation** - Try to access external APIs (blocked)
5. **Data Protection** - Check logs for redacted sensitive data

This demo showcases enterprise-grade AI agent security with real-world e-commerce scenarios!
