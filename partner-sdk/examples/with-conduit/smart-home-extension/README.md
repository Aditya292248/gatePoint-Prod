# Smart Home Chrome Extension Agent

This example shows how to embed the Conduit partner SDK inside a Chrome
extension that coordinates a suite of smart-home devices. The AI agent inspects
mock appliance data and issues signed tool calls that:

- Restock essentials from a smart fridge supplier when inventory is low.
- Schedule off-peak Tesla charging based on the current battery level.
- Start an evening dishwasher run and order additional detergent pods when the
  stock dips below a policy threshold.
- Queue laundry loads with fabric-specific cycles.
- Book an autonomous cleaning crew with autopay guardrails.

Along the way the workflow annotates each request with fee estimates and policy
flags so that Conduit can enforce partner-specific restrictions.

## Folder layout

```
smart-home-extension/
├── README.md                  # This guide
├── agent.ts                   # Reusable orchestration logic
├── run.ts                     # CLI runner for local testing
├── env/
│   └── .env.example           # Sample environment variables
└── extension/
    ├── background.ts          # Service worker that drives the workflow
    └── manifest.json          # Chrome extension metadata
```

The TypeScript sources compile into `dist/examples/with-conduit/smart-home-extension/**`
after running `npm run build` from the `partner-sdk` package.

## Prerequisites

1. Install dependencies once from the repository root:

   ```bash
   npm install
   ```

2. Create an environment file that matches your target Conduit tenant. Copy the
   provided template and update the placeholders:

   ```bash
   cp examples/with-conduit/smart-home-extension/env/.env.example \
     examples/with-conduit/smart-home-extension/env/.env.dev.local
   ```

3. Export the environment file path whenever you run the helper scripts:

   ```bash
   export CONDUIT_ENV_FILE=examples/with-conduit/smart-home-extension/env/.env.dev.local
   ```

## Register the agent

Generate the key pair, register the agent, and download its certificate using
the shared helper:

```bash
npm run register-agent
```

The script respects `CONDUIT_ENV_FILE` and writes the generated credentials back
into your environment file.

## Submit the policy

The example ships with a policy document at
[`../../policies/smart-home-automation.json`](../../policies/smart-home-automation.json).
It restricts each mock API call to the documented host, enforces off-peak
charging for the Tesla, and requires approval for high-value cleaning jobs.
Submit the policy once the agent has been registered:

```bash
npm run submit-policy -- --policy ../../policies/smart-home-automation.json
```

## Run the workflow from the CLI

Build the SDK and invoke the orchestration locally. The helper script loads the
same environment variables as the extension so you can iterate quickly without a
browser:

```bash
npm run run:smart-home-extension
```

By default the workflow operates in dry-run mode and simply logs the structured
requests. Set `SMART_HOME_DRY_RUN=false` in your environment file to send real
HTTP calls through the Conduit gateway.

You can override the default automation plan by pointing
`SMART_HOME_PLAN_FILE` at a JSON document that contains a partial
`SmartHomePlan` object. Only the provided fields are merged; anything omitted
falls back to the defaults defined in `agent.ts`.

## Load the Chrome extension

1. Build the SDK to emit the compiled extension assets:

   ```bash
   npm run build
   ```

2. Copy `examples/with-conduit/smart-home-extension/extension/manifest.json` into the output
   directory. The Chrome loader expects all files to live in the same folder, so
   create `dist/examples/with-conduit/smart-home-extension/extension/manifest.json` if it
   does not already exist.

3. Open `chrome://extensions`, enable **Developer mode**, and choose **Load
   unpacked**. Select the
   `dist/examples/with-conduit/smart-home-extension/extension` directory.

4. Configure credentials by running the following snippet in the extension
   console (or wiring your own UI). The values mirror the fields from the
   environment file:

   ```js
   chrome.storage.local.set({
     smartHomeAgentConfig: {
       baseUrl: "https://your-conduit-gateway.example",
       tenantId: "demo-tenant",
       tenantApiKey: "tenant-api-key",
       agentId: "smart-home-extension",
       agentPrivateKey: "base64url-private-key",
     },
     smartHomeAutomationConfig: {
       apiBaseUrl: "https://mock.conduit.house",
       currency: "USD",
       dryRun: true,
     },
     smartHomePlanOverrides: null,
   });
   ```

5. Trigger the automation by sending a runtime message from any extension UI or
   the DevTools console:

   ```js
   chrome.runtime.sendMessage({ type: "smart-home/run", trigger: "manual" });
   ```

   The service worker logs the orchestration summary and returns it to the
   caller.

## Environment variables

The `.env.example` file documents every configurable option. The key settings
include:

- `BASE_URL` – Conduit gateway base URL.
- `TENANT_ID`, `TENANT_API_KEY` – Tenant credentials for agent registration.
- `AGENT_ID`, `AGENT_PRIVATE_KEY_B64URL` – Agent identity and private key.
- `SMART_HOME_API_BASE_URL` – Base URL for the mocked appliance APIs.
- `SMART_HOME_CURRENCY` – Currency code for fee annotations (defaults to `USD`).
- `SMART_HOME_DRY_RUN` – Set to `false` to perform real HTTP calls.
- `SMART_HOME_PLAN_FILE` – Optional path to a JSON file that customises the
  automation plan.

The extension reads the same values from `chrome.storage.local`, making it easy
to keep both environments in sync.
