import "conduit/fetch-auto";
import { randomUUID } from "crypto";
async function requireJson(response, stage) {
    if (!response.ok) {
        const text = await response.text().catch(() => "<unable to read body>");
        throw new Error(`HTTP ${response.status} @ ${stage}: ${text}`);
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("json")) {
        const text = await response.text().catch(() => "<unable to read body>");
        throw new Error(`Expected JSON @ ${stage} (received ${contentType || "unknown"}): ${text}`);
    }
    return response.json();
}
export class EcommerceAgent {
    constructor(opts) {
        this.opts = opts;
        this.stripeApiKey = opts.stripeApiKey;
        this.sendgridApiKey = opts.sendgridApiKey;
        this.defaultCurrency = opts.defaultCurrency ?? "usd";
        this.defaultInsightsUrl = opts.insightsWebhookUrl ?? opts.defaultWebhookUrl;
    }
    /**
     * Buys a product by id and emails a receipt on success.
     * - productApiBase: base URL of catalog API host (e.g., http://localhost:4000)
     * - productId: ID to fetch via GET /api/products/:id
     */
    async buyProduct(productId, buyerEmail, productApiBase = "http://localhost:4000", insightsWebhookUrl) {
        const intent = "ecommerce_purchase";
        const correlationId = randomUUID();
        const baseMeta = {
            correlation_id: correlationId,
            requested_at: new Date().toISOString(),
            product_id: productId,
            buyer_email: buyerEmail,
        };
        // 1) Lookup product from fake catalog
        const catalogUrl = `${productApiBase.replace(/\/+$/, "")}/api/products/${encodeURIComponent(productId)}`;
        const productResponse = await fetch(catalogUrl, {
            headers: { accept: "application/json" },
        });
        const product = await requireJson(productResponse, "lookup_product");
        const amount_cents = product.price_cents;
        const currency = product.currency || this.defaultCurrency;
        // 2) Create + confirm Stripe PaymentIntent (test mode)
        const form = new URLSearchParams({
            amount: String(amount_cents),
            currency,
            payment_method: "pm_card_visa",
            confirm: "true",
            description: `Order for ${product.name} (${product.id})`,
            "metadata[product_id]": product.id,
            "metadata[correlation_id]": correlationId,
            "automatic_payment_methods[enabled]": "true",
            "automatic_payment_methods[allow_redirects]": "never",
        });
        const stripeResponse = await fetch("https://api.stripe.com/v1/payment_intents", {
            method: "POST",
            headers: {
                "content-type": "application/x-www-form-urlencoded",
                authorization: `Basic ${Buffer.from(`${this.stripeApiKey}:`).toString("base64")}`,
            },
            body: form.toString(),
        });
        const stripeBody = await requireJson(stripeResponse, "create_payment");
        const succeeded = stripeBody?.status === "succeeded";
        // 3) Optional: send email via SendGrid when succeeded
        let emailSendResponse = null;
        if (succeeded && this.sendgridApiKey) {
            emailSendResponse = await fetch("https://api.sendgrid.com/v3/mail/send", {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    authorization: `Bearer ${this.sendgridApiKey}`,
                },
                body: JSON.stringify({
                    personalizations: [{ to: [{ email: buyerEmail }] }],
                    from: { email: "sales@fake-store.local", name: "Fake Store" },
                    subject: `Order confirmed — ${product.name}`,
                    content: [
                        {
                            type: "text/plain",
                            value: `Thanks for your purchase!\n\n` +
                                `Product: ${product.name}\n` +
                                `Amount: ${(amount_cents / 100).toFixed(2)} ${currency.toUpperCase()}\n` +
                                `Order ID: ${correlationId}\n`,
                        },
                    ],
                }),
            });
        }
        // 4) Optional: post webhook for analytics or downstream workflows
        let webhookResponse = null;
        const targetWebhook = insightsWebhookUrl ?? this.defaultInsightsUrl;
        if (targetWebhook) {
            webhookResponse = await fetch(targetWebhook, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    intent,
                    correlationId,
                    product,
                    amount_cents,
                    currency,
                    succeeded,
                    meta: baseMeta,
                }),
            });
        }
        return {
            intent,
            orderId: correlationId,
            product,
            amount_cents,
            currency,
            stripePaymentIntent: stripeBody,
            emailSendResponse,
            insightsWebhookResponse: webhookResponse,
        };
    }
}
