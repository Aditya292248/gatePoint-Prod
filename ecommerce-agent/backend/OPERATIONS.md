# Ecommerce Agent Operations

## Overview
The ecommerce agent now runs entirely in standalone mode. All checkout, refund, and discount safeguards are enforced directly by the agent service without relying on the Conduit Trust Gateway.

---

## Core Flows

### Cart & Catalog
- Add, update, and remove cart items through the `/api/cart/*` endpoints.
- Cart state is persisted in the Prisma database.
- Quantity updates above 50 items trigger a policy denial during checkout.

### Checkout
Local rules applied during `agent.checkout()`:
- Empty shipping address → policy denial.
- Per-item quantity ≥ 50 → policy denial with `quantity_limit` reason.
- Orders totaling ≥ $1000 or with 20+ items → order created with status `PENDING` and an approval error returned to the caller.
- Successful orders clear the cart, remove active discounts, and spawn delivery records plus optional Slack notifications.

### Discounts
- Discounts are stored in-memory per user and cleared after a successful checkout.
- Agents may approve up to 10% off the cart total. Requests above 10% are rejected.

### Refunds
Policies enforced in `agent.requestRefund()`:
- Refunds must be requested within 30 days of delivery (otherwise a policy-denied error is thrown).
- Orders ≥ $500 are marked `PENDING_APPROVAL` and require follow-up via admin tools.
- Other refunds are approved immediately and the related order is marked `REFUNDED`.

---

## Admin Utilities
- `GET /api/admin/orders` returns all orders for dashboards.
- `PUT /api/admin/orders/:orderId/status` allows manual status changes (e.g., approving pending refunds or orders).
- Helper methods `handleCheckoutWebhook` and `handleRefundWebhook` remain available for integrating custom approval pipelines.

---

## Local Safeguards Summary
| Scenario | Outcome |
| --- | --- |
| Missing shipping address | Checkout error with `policy_denied` |
| Quantity per item ≥ 50 | Checkout error with `policy_denied` |
| Order total ≥ $1000 or 20+ items | Order saved as `PENDING`, error thrown with `pending_approval` |
| Refund requested > 30 days after delivery | Error with `policy_denied` |
| Refund total ≥ $500 | Refund created as `PENDING_APPROVAL` |
| Discount request > 10% | Discount request rejected |

These rules keep the sample storefront secure while remaining entirely self-contained.
