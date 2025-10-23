import "conduit/fetch-auto";
export interface EcommerceAgentOptions {
    readonly defaultCurrency?: string;
    readonly defaultWebhookUrl?: string;
    readonly stripeApiKey: string;
    readonly sendgridApiKey?: string;
    readonly insightsWebhookUrl?: string;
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
export declare class EcommerceAgent {
    private readonly opts;
    private readonly stripeApiKey;
    private readonly sendgridApiKey?;
    private readonly defaultCurrency;
    private readonly defaultInsightsUrl?;
    constructor(opts: EcommerceAgentOptions);
    /**
     * Buys a product by id and emails a receipt on success.
     * - productApiBase: base URL of catalog API host (e.g., http://localhost:4000)
     * - productId: ID to fetch via GET /api/products/:id
     */
    buyProduct(productId: string, buyerEmail: string, productApiBase?: string, insightsWebhookUrl?: string): Promise<PurchaseResult>;
}
//# sourceMappingURL=agent.d.ts.map