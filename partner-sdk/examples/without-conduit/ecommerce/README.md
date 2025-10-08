# Ecommerce workflow (without Conduit)

This variant demonstrates the ecommerce scenario with direct `fetch` calls. It
is intentionally lightweight so you can run it locally, confirm the behavior,
and then use `conduit-integrate-agent` to migrate the HTTP traffic to the
Conduit gateway.

The flow remains the same:

1. Fetch a product from a catalog API.
2. Create a Stripe PaymentIntent (test mode).
3. Optionally send an email receipt via SendGrid.
4. Optionally post analytics to a webhook.

## Quick start

1. Copy `env/.env.example` to `env/.env.local` and fill in your API keys.
2. Export `NODE_OPTIONS=--loader ts-node/esm` if you prefer to run with `ts-node`.
3. Launch the demo storefront:

   ```bash
   node demo-server.js
   ```

4. Visit `http://localhost:4000` and click "Buy" on a product. The server calls
   `run.ts`, which executes the workflow using plain `fetch`.

You can also run the agent directly:

```bash
npx ts-node run.ts
```

Once you are comfortable with the flow, run `conduit-integrate-agent` against
this folder to scaffold the Conduit gateway integration.
