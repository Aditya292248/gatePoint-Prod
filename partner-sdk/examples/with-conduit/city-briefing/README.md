# City Briefing Agent

This example provisions an agent that assembles a daily "city briefing" using
Conduit's HTTP tool and OpenAI for summarization. The folder contains
everything you need to register the agent, submit a matching policy, and run the
workflow end-to-end without touching global repository state.

## Prerequisites

1. Install dependencies from the repository root:

   ```bash
   npm install
   ```

2. Create a copy of `env/.env.example` that matches the environment you are
   targeting. Secrets should live in files such as:

   - `env/.env.dev.local`
   - `env/.env.staging.local`
   - `env/.env.prod.local`

   Export the path via `CONDUIT_ENV_FILE` whenever you run scripts. For example:

   ```bash
   export CONDUIT_ENV_FILE=examples/with-conduit/city-briefing/env/.env.dev.local
   ```

## Generate an Ed25519 key pair

Before registering the agent you need an Ed25519 key pair. The repository ships
with a helper that emits base64url-encoded keys that can be copied straight into
your environment file. Run it from the `partner-sdk/` workspace:

```bash
cd partner-sdk
npm run build
node generate-keys.mjs
```

The script prints both `AGENT_PRIVATE_KEY_B64URL` and `AGENT_PUBLIC_KEY_B64URL`.
Only the private key needs to be stored in your `.env` file for the city
briefing workflow; keep the public key somewhere safe in case you ever need to
call the raw registration API manually.

## Register the agent

Use the helper script to finish registration and download the certificate once
your `.env` file is populated with the values printed above (plus the tenant
information from the portal):

```bash
cd partner-sdk
npm run register-agent
```

## Submit the policy

The policy JSON lives at `../../policies/city-briefing-policy.json`. Submit it
after registration:

```bash
npm run submit-policy
```

## Run the agent

Execute the orchestration after building the SDK:

```bash
npm run run:city-briefing
```

The script respects `CONDUIT_ENV_FILE`, so you can keep separate files for each
tenant or deployment target without juggling exports.

## Environment variables

See `env/.env.example` for the required keys. At a minimum you must supply
values for:

- `BASE_URL`
- `TENANT_ID`
- `TENANT_API_KEY`
- `AGENT_ID`
- `AGENT_PRIVATE_KEY_B64URL`
- `OPENAI_API_KEY`

> **Why is `TENANT_ID` required?** Each agent is scoped to a tenant so the
> gateway can enforce RBAC, policies, and billing. The dashboard shows your
> tenant identifier after signup—copy it into the example's `.env` file.

Optional overrides include:

- `OPENAI_MODEL`
- `TOOL_ID`
- `DEFAULT_COUNTRY`
- `DEFAULT_WEBHOOK_URL`
- `CITY`
- `COUNTRY`
- `WEBHOOK_URL`
