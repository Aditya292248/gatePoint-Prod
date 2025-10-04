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

### Partner SDK example agent

The partner SDK ships with an OpenAI-powered example agent that demonstrates:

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

## Testing

Recommended local checks:

- Gateway type-check & build: `cd gateway && npm run build`
- Partner SDK build: `cd partner-sdk && npm run build`

Additional manual verification steps are listed in the sections above.
