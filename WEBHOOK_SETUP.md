# Gateway Webhook Setup Guide

## Overview

The Gateway now supports sending webhook notifications to agent backends when approvals/denials occur. This enables automatic database updates and real-time processing.

## Architecture

```
┌─────────────────────────────┐
│  Dashboard (Frontend)       │
│  Port: 5173                 │
│  User approves/denies       │
└──────────┬──────────────────┘
           │ HTTP POST
           ↓
┌─────────────────────────────┐
│  Gateway (Backend)          │
│  Port: 3000                 │
│  Updates approval status    │
│  Sends webhook →            │
└──────────┬──────────────────┘
           │ HTTP POST (webhook)
           ↓
┌─────────────────────────────┐
│  Ecommerce Agent (Backend)  │
│  Port: 3001                 │
│  Receives webhook           │
│  Updates database           │
└─────────────────────────────┘
```

## Gateway Setup

### 1. Add Webhook Environment Variables

The Gateway needs to know where to send webhook notifications. Add these to your Gateway's `.env` file:

**File: `conduit/gateway/.env`**

```bash
# ... existing environment variables ...

# Webhook Configuration
WEBHOOK_URL=http://localhost:3001/api/webhooks/gateway
WEBHOOK_SECRET=your-secure-webhook-secret-here
```

**Environment Variables:**

- `WEBHOOK_URL` - The URL where the Gateway will POST webhook notifications (required)
- `WEBHOOK_SECRET` - A secret key for HMAC signature verification (optional but recommended)

### 2. Generate a Webhook Secret

For security, generate a strong random secret:

```bash
# On Windows PowerShell:
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes)

# On Linux/Mac:
openssl rand -base64 32
```

Add the generated secret to **both**:
- `conduit/gateway/.env` as `WEBHOOK_SECRET`
- `conduit/ecommerce-agent/.env` as `WEBHOOK_SECRET`

### 3. Restart the Gateway

```bash
cd conduit/gateway
npm run dev
```

The Gateway will now send webhook notifications when approvals/denials occur.

## Ecommerce Agent Setup

The ecommerce agent already has the webhook endpoint configured and ready to receive notifications.

### Environment Variables

**File: `conduit/ecommerce-agent/.env`**

```bash
# ... existing environment variables ...

# Webhook Security (must match Gateway's WEBHOOK_SECRET)
WEBHOOK_SECRET=your-secure-webhook-secret-here
```

## Webhook Event Format

The Gateway sends webhook notifications in the following format:

### Approval Event

```json
{
  "event": "approval.approved",
  "timestamp": "2025-10-13T10:30:45.123Z",
  "data": {
    "toolCallId": "abc123",
    "tenantId": "06f36e7b-0dc7-47e5-8db0-eb36932330be",
    "agentId": "ecommerce-agent",
    "toolId": "process_refund",
    "status": "SUCCEEDED",
    "args": {
      "customerId": "cust_123",
      "orderId": "order_456",
      "amount": 99.99
    },
    "result": {
      "refundId": "ref_789"
    }
  }
}
```

### Denial Event

```json
{
  "event": "approval.denied",
  "timestamp": "2025-10-13T10:30:45.123Z",
  "data": {
    "toolCallId": "abc123",
    "tenantId": "06f36e7b-0dc7-47e5-8db0-eb36932330be",
    "agentId": "ecommerce-agent",
    "toolId": "place_order",
    "status": "FAILED",
    "args": {
      "customerId": "cust_123",
      "items": [...]
    }
  }
}
```

## Security

### HMAC Signature Verification

When `WEBHOOK_SECRET` is configured, the Gateway includes an HMAC signature in the `X-Webhook-Signature` header:

```
X-Webhook-Signature: a1b2c3d4e5f6...
```

The ecommerce agent automatically verifies this signature to ensure the webhook came from your Gateway.

**Signature Algorithm:**
```
HMAC-SHA256(webhook_body, WEBHOOK_SECRET)
```

## Testing

### 1. Start All Services

```bash
# Terminal 1: Gateway
cd conduit/gateway
npm run dev

# Terminal 2: Ecommerce Agent Backend
cd conduit/ecommerce-agent/backend
npm run server

# Terminal 3: Ecommerce Frontend
cd conduit/ecommerce-agent/frontend
npm run dev
```

### 2. Trigger an Approval

1. Visit the ecommerce site: http://localhost:5174
2. Add items to cart (over $100 to require approval)
3. Place an order
4. Visit the Gateway dashboard: http://localhost:5173
5. Approve or deny the pending order

### 3. Check Logs

**Gateway logs should show:**
```
[Webhook] Sending approval.approved notification for tool call abc123
[Webhook] Successfully sent approval.approved notification
```

**Agent logs should show:**
```
[Webhook] Received approval.approved event for tool call abc123
[Webhook] Verified signature
[Database] Updated order ord_abc123 to status: CONFIRMED
[Webhook] Successfully processed webhook
```

## Troubleshooting

### Webhook not being sent

**Check Gateway logs:**
```
[Webhook] No WEBHOOK_URL configured, skipping notification
```

**Solution:** Add `WEBHOOK_URL` to `conduit/gateway/.env` and restart.

### Webhook failing to deliver

**Gateway logs show:**
```
[Webhook] Failed to send notification: 404 Not Found
```

**Solutions:**
1. Verify the ecommerce agent is running on port 3001
2. Check the `WEBHOOK_URL` is correct: `http://localhost:3001/api/webhooks/gateway`
3. Ensure the webhook endpoint exists in `conduit/ecommerce-agent/backend/src/server.ts`

### Signature verification failing

**Agent logs show:**
```
[Webhook] Invalid signature
```

**Solutions:**
1. Ensure `WEBHOOK_SECRET` is **identical** in both `.env` files
2. Regenerate a new secret and update both files
3. Restart both Gateway and Agent

### Database not updating

**Agent logs show:**
```
[Webhook] Successfully processed webhook
```

**But database shows old status:**

**Solutions:**
1. Check the Prisma schema is up to date: `npm run prisma:generate`
2. Verify database connection: Check `ECOMMERCE_DATABASE_URL` in `.env`
3. Check for database errors in logs

## Development vs Production

### Development (localhost)

```bash
# Gateway .env
WEBHOOK_URL=http://localhost:3001/api/webhooks/gateway

# Agent .env
PORT=3001
```

### Production (deployed)

```bash
# Gateway .env
WEBHOOK_URL=https://your-agent-domain.com/api/webhooks/gateway

# Agent .env
PORT=3001
```

**Important:** In production, always use HTTPS and configure `WEBHOOK_SECRET` for security!

## Summary

✅ **Gateway Changes:**
- Added `WEBHOOK_URL` and `WEBHOOK_SECRET` environment variables
- Sends POST requests to agent backend on approval/denial
- Includes HMAC signature for verification

✅ **Agent Changes:**
- Webhook endpoint at `/api/webhooks/gateway`
- Verifies HMAC signature
- Updates database automatically
- Handles both refund and order approvals

✅ **Security:**
- HMAC signature verification
- Prevents unauthorized webhook calls
- Protects against replay attacks

---

**Ready to test!** 🚀

Follow the testing steps above to verify end-to-end webhook delivery and database updates.

