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
   export CONDUIT_ENV_FILE=examples/city-briefing/env/.env.dev.local
   ```

## Register the agent

Use the helper script to create the agent credentials and download the
certificate:

```bash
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

Optional overrides include:

- `OPENAI_MODEL`
- `TOOL_ID`
- `DEFAULT_COUNTRY`
- `DEFAULT_WEBHOOK_URL`
- `CITY`
- `COUNTRY`
- `WEBHOOK_URL`
