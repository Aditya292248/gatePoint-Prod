// partner-sdk/examples/with-conduit/ecommerce/agent.ts
import { randomUUID } from "crypto";
import {
  deriveToolIdFromUrl,
  type GatewayHttpRequest,
  type HttpToolCallData,
  type ToolCallResult,
} from "../../../src/client.js";
import { ConduitAgent, type ConduitAgentOptions } from "../../../src/agent.js";

const missingResponseError = (stage: string): Error =>
  new Error(`Gateway did not return an upstream response @ ${stage}.`);

const requireResponse = (
  call: ToolCallResult<HttpToolCallData>,
  stage: string,
): NonNullable<HttpToolCallData["response"]> => {
  if (!call.data.response) {
    throw missingResponseError(stage);
  }

  return call.data.response;
};

export interface EcommerceAgentOptions extends ConduitAgentOptions {
  readonly toolId?: string;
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
  readonly emailSendResult?: ToolCallResult<HttpToolCallData> | null;
  readonly insightsWebhookCall?: ToolCallResult<HttpToolCallData> | null;
}

export class EcommerceAgent {
  private readonly agent: ConduitAgent;
  private readonly stripeApiKey: string;
  private readonly sendgridApiKey?: string;
  private readonly defaultCurrency: string;
  private readonly defaultInsightsUrl?: string;

  constructor(private readonly opts: EcommerceAgentOptions) {
    this.agent = new ConduitAgent(opts);
    this.stripeApiKey = opts.stripeApiKey;
    this.sendgridApiKey = opts.sendgridApiKey;
    this.defaultCurrency = opts.defaultCurrency ?? "usd";
    this.defaultInsightsUrl = opts.insightsWebhookUrl ?? opts.defaultWebhookUrl;
  }

  private resolveToolId(url: string): string {
    if (this.opts.toolId) {
      return this.opts.toolId;
    }

    return deriveToolIdFromUrl(url);
  }

  private async performJsonRequest<T>(
    request: GatewayHttpRequest,
    intent: string,
    meta: Record<string, unknown>
  ): Promise<{ call: ToolCallResult<HttpToolCallData>; data: T }> {
    const result = await this.agent.invokeHttp<HttpToolCallData>(request, {
      toolId: this.resolveToolId(request.url),
      intent,
      meta,
    });

    const stage = typeof meta.stage === "string" ? meta.stage : "unknown_stage";
    const response = requireResponse(result, stage);

    if (result.status !== "succeeded") {
      throw new Error(`Gateway call failed (upstream ${response.status}) @ ${stage}`);
    }
    if (response.body_encoding !== "json") {
      throw new Error(`Expected JSON body @ ${stage}`);
    }
    return { call: result, data: response.body as T };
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
    insightsWebhookUrl?: string
  ): Promise<PurchaseResult> {
    await this.agent.ready();

    const intent = "ecommerce_purchase";
    const correlationId = randomUUID();
    const baseMeta = {
      correlation_id: correlationId,
      requested_at: new Date().toISOString(),
      product_id: productId,
      buyer_email: buyerEmail,
    } as const;

    // 1) Lookup product from fake catalog (must be allowed by policy)
    const catalogUrl = `${productApiBase.replace(/\/+$/, "")}/api/products/${encodeURIComponent(
      productId
    )}`;
    const productResp = await this.performJsonRequest<Product>(
      { url: catalogUrl, headers: { accept: "application/json" } },
      intent,
      { ...baseMeta, stage: "lookup_product" }
    );

    const product = productResp.data;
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
    }).toString();

    const stripeReq: GatewayHttpRequest = {
      url: "https://api.stripe.com/v1/payment_intents",
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from(this.stripeApiKey + ":").toString("base64")}`,
      },
      payload: form,
    };

    const stripeCall = await this.agent.invokeHttp<HttpToolCallData>(stripeReq, {
      toolId: this.resolveToolId(stripeReq.url),
      intent,
      meta: { ...baseMeta, stage: "create_payment" },
    });

    const stripeStage = "create_payment";
    const stripeResponse = requireResponse(stripeCall, stripeStage);

    if (stripeCall.status !== "succeeded") {
      console.error("Stripe call failed:", {
        status: stripeCall.status,
        httpStatus: stripeResponse.status,
        response: stripeResponse.body,
        request: {
          url: stripeReq.url,
          headers: { ...stripeReq.headers, authorization: "[REDACTED]" },
          payload: stripeReq.payload
        }
      });
      throw new Error(
        `Stripe call failed (upstream ${stripeResponse.status}): ${JSON.stringify(stripeResponse.body)}`
      );
    }
    if (stripeResponse.body_encoding !== "json") {
      throw new Error("Stripe response not JSON.");
    }
    const stripeBody = stripeResponse.body as any;
    const succeeded = stripeBody?.status === "succeeded";

    // 3) Optional: send email via SendGrid when succeeded
    let emailSendResult: ToolCallResult<HttpToolCallData> | null = null;
    if (succeeded && this.sendgridApiKey) {
      const emailReq: GatewayHttpRequest = {
        url: "https://api.sendgrid.com/v3/mail/send",
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.sendgridApiKey}`,
        },
        payload: {
          personalizations: [{ to: [{ email: buyerEmail }] }],
          from: { email: "sales@fake-store.local", name: "Fake Store" },
          subject: `Order confirmed — ${product.name}`,
          content: [
            {
              type: "text/plain",
              value:
                `Thanks for your purchase!\n\n` +
                `Product: ${product.name}\n` +
                `Amount: ${(amount_cents / 100).toFixed(2).toString()} ${currency.toUpperCase()}\n` +
                `Order ID: ${correlationId}\n`,
            },
          ],
        },
      };
      emailSendResult = await this.agent.invokeHttp<HttpToolCallData>(emailReq, {
        toolId: this.resolveToolId(emailReq.url),
        intent,
        meta: { ...baseMeta, stage: "send_email" },
      });
    }

    // 4) Insights webhook (optional)
    const insightsUrl = insightsWebhookUrl || this.defaultInsightsUrl;
    let insightsWebhookCall: ToolCallResult<HttpToolCallData> | null = null;
    if (insightsUrl) {
      insightsWebhookCall = await this.agent.invokeHttp<HttpToolCallData>(
        {
          url: insightsUrl,
          method: "POST",
          headers: { "content-type": "application/json" },
          payload: {
            correlation_id: correlationId,
            product,
            amount_cents,
            currency,
            stripe: { id: stripeBody?.id, status: stripeBody?.status },
            email_sent: !!emailSendResult,
          },
        },
        {
          toolId: this.resolveToolId(insightsUrl),
          intent,
          meta: { ...baseMeta, stage: "insights_webhook" },
        }
      );
    }

    return {
      intent,
      orderId: correlationId,
      product,
      amount_cents,
      currency,
      stripePaymentIntent: stripeBody,
      emailSendResult,
      insightsWebhookCall,
    };
  }
}
