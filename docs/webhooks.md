# Gateway Webhooks

The gateway can POST a notification to one URL whenever a reviewer approves or denies a held tool call in the dashboard. Approvals that expire send nothing.

## Configuration

Set these in the gateway's `.env`:

```bash
WEBHOOK_URL=https://your-backend.example.com/webhooks/gateway
WEBHOOK_SECRET=your-secure-webhook-secret-here
```

- `WEBHOOK_URL` (optional): where the gateway sends notifications. If it is unset, no webhooks are sent.
- `WEBHOOK_SECRET` (optional, recommended): when set, each request carries an `X-Webhook-Signature` header so the receiver can verify it came from the gateway.

Generate a secret with `openssl rand -base64 32`.

## Events

| Event               | Sent when                       |
| ------------------- | ------------------------------- |
| `approval.approved` | A pending tool call is approved |
| `approval.denied`   | A pending tool call is denied   |

**Approve all** and **Deny all** on a run's card (see [Code Mode](code-mode.md)) send one webhook for each tool call they decide, and none for the ones they skip.

Delivery is fire-and-forget: the gateway makes a single attempt and logs failures without retrying.

## Request

```
POST <WEBHOOK_URL>
Content-Type: application/json
User-Agent: Gatepoint-Gateway/1.0
X-Webhook-Signature: <hex HMAC-SHA256 of the raw body>   (only if WEBHOOK_SECRET is set)
```

Body:

```json
{
  "event": "approval.approved",
  "timestamp": "2025-10-13T10:30:45.123Z",
  "data": {
    "toolCallId": "abc123",
    "tenantId": "<tenant id>",
    "agentId": "<agent id>",
    "toolId": "gmail.forward",
    "status": "APPROVED",
    "args": {},
    "meta": {},
    "result": null
  }
}
```

`toolId` is the connector action. The webhook is sent at the decision, before an approved call runs, so `status` is `APPROVED` or `DENIED` and `result` is normally `null`. `args`, `meta` and `result` are the tool call's stored arguments, metadata and response, and may be `null`.

## Verifying the signature

Compute the HMAC over the raw request body, not a re-serialized object, and compare in constant time:

```ts
import { createHmac, timingSafeEqual } from "crypto";

function isValidSignature(rawBody: string, header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(header, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Reject requests whose signature does not match.
