# Conduit

This repository contains the Conduit platform services and SDK. The project is organized into two packages:

- `gateway/`: Express-based gateway service that will expose Conduit APIs.
- `partner-sdk/`: Node.js SDK that partner developers use to integrate with Conduit.

Both packages are written in TypeScript and include build tooling to get started.

## Getting started

### Prerequisites

- Node.js 20+
- PostgreSQL database (Supabase-compatible connection string)

### Environment variables

The gateway reads configuration from `gateway/.env`. Use the example file as a starting point:

```bash
cp gateway/.env.example gateway/.env
```

Populate the following values:

- `DATABASE_URL`: Supabase/Postgres connection string
- `JWT_SECRET`: Secret used to sign short-lived bearer tokens
- `ROOT_ADMIN_TOKEN`: Secure token for tenant creation (see Security section)
- `GW_CA_ED25519_PRIVATE_B64` / `GW_CA_ED25519_PUBLIC_B64`: Optional gateway certificate authority key pair encoded as Base64 (not URL-safe). These enable certificate issuance for agents.

### Install dependencies

Install dependencies for both workspaces:

```bash
cd gateway && npm install
cd ../partner-sdk && npm install
```

### Database migration & Prisma client

Run the initial migration and generate the Prisma client:

```bash
cd gateway
npx prisma migrate deploy
npx prisma generate
```

### Running the gateway locally

```bash
cd gateway
npm run dev
```

The gateway listens on `http://localhost:3000` by default.

### Partner SDK quick start

Use the new `ConduitAgent` helper to reach any gateway tool in just a few lines:

```ts
import { promises as fs } from "node:fs";
import { ConduitAgent } from "@conduit/partner-sdk";

const privateKey = (await fs.readFile(process.env.AGENT_PRIVATE_KEY_PATH!, "utf8")).trim();

const agent = new ConduitAgent({
  baseUrl: process.env.BASE_URL!,
  tenantId: process.env.TENANT_ID!,
  agentId: process.env.AGENT_ID!,
  agentPrivateKey: privateKey,
  tenantApiKey: process.env.TENANT_API_KEY!,
});

const result = await agent.http("https://example.org");
const response = result.data.response;

if (!response) {
  console.log(`Call completed without an upstream response (status: ${result.status})`);
} else {
  console.log(response.status);
}
```

The agent automatically registers itself (handling certificates and signed
requests) the first time you invoke a tool. If you disable auto-registration by
passing `{ autoRegister: false }`, call `await agent.register()` before making
any requests.

### Route HTTP requests through Conduit with fetch

Importing `@conduit/partner-sdk/fetch-auto` decorates the global `fetch` so existing
code keeps working while gaining approval checks, policy enforcement, and response
reporting. This is the recommended integration path for agents that already use
`fetch`.

You can attach metadata for Conduit policies by providing a `conduit` property on the
request init object:

```ts
const response = await fetch("https://api.example.com/orders", {
  method: "POST",
  body: JSON.stringify(payload),
  headers: { "content-type": "application/json" },
  conduit: {
    intent: "create_order",
    meta: { source: "checkout_flow" },
  },
});

console.log(response.conduit.call.status);
```

If you need to bypass the gateway for a particular call (for example, to hit a local
health check), include `conduit: { bypass: true }` or omit the decorator import for
that environment.

### Scaffold a gateway agent project

Use the interactive CLI to generate a ready-to-run agent workspace in seconds:

```bash
npx create-agent-gateway-app
```

The scaffolder will prompt for your tenant ID, tenant API key, and an optional
agent name before it:

1. Generates a fresh Ed25519 key pair locally (private key stored on disk).
2. Registers the agent with the Conduit gateway using the supplied API key and
   returns the generated agent ID.
3. Writes a `.env` file with the IDs and key path, plus a `src/index.ts`
   example wired up to the partner SDK.
4. Installs dependencies and prints the next steps (`cd` then `npm start`).

Re-run the CLI any time you need a new agent workspace or to rotate the
underlying project boilerplate.

> **Local testing.** Run `npm install` from the repository root to link the
> bundled `create-agent-gateway-app` package so that `npx create-agent-gateway-app`
> resolves to the local binary even before publishing to npm.

### Personal access tokens

From the Conduit dashboard you can issue short-lived personal access tokens to
authenticate development CLIs without exposing long-lived tenant API keys. Visit
the **Connect partner SDK** card inside the dashboard to mint a token (visible
only once) and review recent tokens for your workspace.

### Partner SDK example agent

The partner SDK also ships with an OpenAI-powered example agent that demonstrates:

1. Ed25519 key generation & agent registration
2. Challenge/verify authentication to obtain a bearer token
3. Request signing for `/v1/call`
4. Optional certificate issuance when the gateway CA variables are configured

To try it out:

1. Generate a keypair (only once):

   ```bash
   node -e "(async () => { const sdk = await import('./dist/index.js'); const kp = await sdk.generateEd25519KeyPair(); console.log(kp); })()" --experimental-modules
   ```

   (or call `generateEd25519KeyPair()` from your own script.)

2. Create a script (e.g. `examples/run-agent.mjs`) similar to:

   ```javascript
   import { ExampleGatewayAgent } from "@conduit/partner-sdk";

   const agent = new ExampleGatewayAgent({
     baseUrl: "http://localhost:3000",
     tenantId: "demo-tenant",
     agentId: "demo-agent",
     agentPrivateKey: process.env.AGENT_PRIVATE_KEY_B64URL,
     openAiApiKey: process.env.OPENAI_API_KEY,
     toolId: "demo.echo",
   });

   const result = await agent.runOnce("Check connectivity with the demo tool");
   console.log(JSON.stringify(result, null, 2));
   ```

3. Run the agent:

   ```bash
   cd partner-sdk
   npm run build
   node --env-file=.env examples/run-agent.mjs
   ```

   The response echoes the intent payload acknowledged by the gateway.

## 🛡️ Policy management

Partners can register deterministic JSON policies that guard both tool inputs and outputs.

- **Submit policy** – `POST /v1/policies/submit`
  - Body includes the policy document, an agent certificate, and a detached Ed25519 signature over the canonical policy JSON.
  - Policies are versioned automatically (`version` increments per `policy_id`).
- **List policies** – `GET /v1/policies`
  - Filter by `policy_id`, `tool_id`, `agent_id`, or include disabled versions via `include_disabled=true`.
- **Toggle policy** – `PATCH /v1/policies/:policyRecordId`
  - Enables/disables a stored version without resubmitting the policy JSON.

At call time the gateway loads the tenant's active policies and evaluates request and response phases. `deny` responses block execution, `require_approval` creates `Approval` records for human review, and `redact` applies JSONPath-driven masking before results return to the agent.

The partner SDK exposes matching helpers:

- `client.submitPolicy(document, { isEnabled })`
- `client.listPolicies({ policyId, toolId, agentId, includeDisabled })`
- `client.setPolicyEnabled(policyRecordId, enabled)`

All helpers canonicalize and sign the policy document automatically using the agent's keypair and cached certificate.

### Example: city briefing agent guardrails

The sample policy at [`policies/city-briefing-policy.json`](policies/city-briefing-policy.json) demonstrates how to lock the
city briefing agent to the public APIs it expects and sanitize risky outputs:

- Default effect is `deny`, so only the documented hosts (`nominatim.openstreetmap.org`, `api.open-meteo.com`,
  `api.sunrise-sunset.org`, and `webhook.site`) are explicitly allowed.
- Response-phase rules redact OpenStreetMap licence and bounding box fields before they are recorded.
- High wind speeds (>15 m/s) from Open-Meteo trigger a `require_approval` decision so an operator can confirm any
  resulting guidance before it is delivered.

## 🔐 Security

The gateway uses **tenant API keys** for secure agent registration. Each tenant must have a valid API key to register agents.

### Setup Security

1. **Generate root admin token:**
   ```bash
   cd gateway
   node scripts/generate-admin-token.js
   ```

2. **Add token to .env:**
   ```bash
   ROOT_ADMIN_TOKEN=your-generated-token
   ```

3. **Create a tenant:**
   ```bash
   curl -X POST http://localhost:3000/v1/tenants \
     -H "Content-Type: application/json" \
     -H "X-Root-Admin-Token: YOUR_TOKEN" \
     -d '{"tenant_id": "demo-tenant", "name": "Demo Tenant"}'
   ```

4. **Create an agent from the portal workspace:**
   ```bash
   curl -X POST http://localhost:3000/v1/dashboard/agents \
     -H "Content-Type: application/json" \
     -H "X-Root-Admin-Token: YOUR_PORTAL_SESSION_TOKEN" \
     -d '{"name": "Demo Agent"}'
   ```
   This endpoint uses your portal session to scope the agent to the active tenant and returns the generated `agent_id`.

5. **Generate a tenant API key for the SDK:**
   In the dashboard, open the **Connect partner SDK** card and click **Generate API key**. The portal will mint a tenant-scoped
   API key, display it once for you to copy, and update the instructions with a ready-to-run shell snippet. You can also issue
   a key via the API:
   ```bash
   curl -X POST http://localhost:3000/v1/dashboard/tenant/api-key \
     -H "Content-Type: application/json" \
     -H "X-Root-Admin-Token: YOUR_PORTAL_SESSION_TOKEN"
   ```

6. **Configure the partner SDK with the portal-provisioned values:**
   ```bash
   cd partner-sdk
   export BASE_URL=http://localhost:3000
   export TENANT_ID=<tenant_id_from_dashboard>
   export TENANT_API_KEY=<tenant_api_key_from_connect_card>
   export AGENT_ID=<agent_id_from_dashboard>
   # Run generate-keys.mjs to create an Ed25519 key pair and capture AGENT_PRIVATE_KEY_B64URL
   export AGENT_PRIVATE_KEY_B64URL=<agent_private_key_from_generate_keys>
   npx tsx register-agent.ts
   ```

   The `generate-keys.mjs` helper prints both the private and public halves of
   the key pair. Only the private key needs to live in your environment file for
   SDK usage—the public key is useful when you call the raw
   `/v1/agents/register` endpoint yourself.

7. **Use the tenant API key for agent registration:**
   ```bash
   curl -X POST http://localhost:3000/v1/agents/register \
     -H "Content-Type: application/json" \
     -H "X-Tenant-Api-Key: YOUR_TENANT_API_KEY" \
     -d '{"tenant_id": "<tenant_id_from_portal>", "agent_id": "<agent_id_from_portal>", "agent_pubkey_b64url": "YOUR_ED25519_KEY"}'
   ```

### Security Features
- ✅ **bcrypt-hashed API keys** (never stored in plaintext)
- ✅ **32-byte random keys** with base64url encoding
- ✅ **Constant-time comparison** (prevents timing attacks)
- ✅ **API key expiration** support
- ✅ **Tenant isolation** (each tenant has its own API key)

## Testing

Recommended local checks:

- Gateway type-check & build: `cd gateway && npm run build`
- Partner SDK build: `cd partner-sdk && npm run build`

Additional manual verification steps are listed in the sections above.
