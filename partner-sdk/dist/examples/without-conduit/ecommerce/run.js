import { EcommerceAgent } from './agent.js';
const requireEnv = (key) => {
    const value = process.env[key];
    if (!value) {
        throw new Error(`Missing env var: ${key}`);
    }
    return value;
};
const agent = new EcommerceAgent({
    stripeApiKey: requireEnv('STRIPE_API_KEY'), // sk_test_...
    sendgridApiKey: process.env.SENDGRID_API_KEY,
    insightsWebhookUrl: process.env.INSIGHTS_WEBHOOK_URL,
    defaultWebhookUrl: process.env.DEFAULT_WEBHOOK_URL,
    defaultCurrency: process.env.DEFAULT_CURRENCY ?? 'usd',
});
const productId = process.env.PRODUCT_ID ?? 'sku-001';
const buyerEmail = process.env.BUYER_EMAIL ?? 'buyer@example.com';
const productApiBase = process.env.PRODUCT_API_BASE ?? 'http://localhost:4000';
const insightsUrl = process.env.INSIGHTS_WEBHOOK_URL || undefined;
const result = await agent.buyProduct(productId, buyerEmail, productApiBase, insightsUrl);
console.log(JSON.stringify(result, null, 2));
