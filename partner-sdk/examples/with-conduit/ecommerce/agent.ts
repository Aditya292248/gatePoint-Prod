import "@conduit/partner-sdk/fetch-auto";
import { randomUUID } from "crypto";

export interface EcommerceAgentOptions {
  readonly defaultCurrency?: string;
  readonly defaultWebhookUrl?: string;
  readonly stripeApiKey: string;        // Stripe test secret: sk_test_...
  readonly sendgridApiKey?: string;     // optional
  readonly insightsWebhookUrl?: string; // optional fallback
}

export interface Product {
  id: string;
  name: string;
  price_cents: number;
  currency: string;
  description?: string;
}

export interface PurchaseResult {
  readonly intent: string;
  readonly orderId: string;
  readonly product: Product;
  readonly amount_cents: number;
  readonly currency: string;
  readonly stripePaymentIntent: unknown;
  readonly emailSendResponse?: Response | null;
  readonly insightsWebhookResponse?: Response | null;
}

async function requireJson<T>(response: Response, stage: string): Promise<T> {
  if (!response.ok) {
    const text = await response.text().catch(() => "<unable to read body>");
    throw new Error(`HTTP ${response.status} @ ${stage}: ${text}`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("json")) {
    const text = await response.text().catch(() => "<unable to read body>");
    throw new Error(`Expected JSON @ ${stage} (received ${contentType || "unknown"}): ${text}`);
  }

  return response.json() as Promise<T>;
}

export class EcommerceAgent {
  private readonly stripeApiKey: string;

  private readonly sendgridApiKey?: string;

  private readonly defaultCurrency: string;

  private readonly defaultInsightsUrl?: string;

  constructor(private readonly opts: EcommerceAgentOptions) {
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
  async buyProduct(
    productId: string,
    buyerEmail: string,
    productApiBase = "http://localhost:4000",
    insightsWebhookUrl?: string,
  ): Promise<PurchaseResult> {
    const intent = "ecommerce_purchase";
    const correlationId = randomUUID();
    const baseMeta = {
      correlation_id: correlationId,
      requested_at: new Date().toISOString(),
      product_id: productId,
      buyer_email: buyerEmail,
    } as const;

    // 1) Lookup product from fake catalog
    const catalogUrl = `${productApiBase.replace(/\/+$/, "")}/api/products/${encodeURIComponent(productId)}`;
    const productResponse = await fetch(catalogUrl, {
      headers: { accept: "application/json" },
    });
    const product = await requireJson<Product>(productResponse, "lookup_product");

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

    const stripeBody = await requireJson<any>(stripeResponse, "create_payment");
    const succeeded = stripeBody?.status === "succeeded";

    // 3) Optional: send email via SendGrid when succeeded
    let emailSendResponse: Response | null = null;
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
              value:
                `Thanks for your purchase!\n\n` +
                `Product: ${product.name}\n` +
                `Amount: ${(amount_cents / 100).toFixed(2)} ${currency.toUpperCase()}\n` +
                `Order ID: ${correlationId}\n`,
            },
          ],
        }),
      });
    }

    // 4) Optional: post webhook for analytics or downstream workflows
    let webhookResponse: Response | null = null;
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
