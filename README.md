# Gatepoint

Gatepoint is a governance gateway between AI agents and the tools they use. Agents send tool calls through the gateway instead of calling tools directly. The gateway checks each call against your policies, holds risky calls until a human approves them, redacts sensitive data in responses, and records an audit trail of every call.

> **Status: early.** Gatepoint is being rebuilt as an MCP-first gateway. Expect breaking changes on `main`.

## Roadmap

- Gmail as the first MCP connector.
- Eight prebuilt connectors with checkbox permissions per connector: Read, Create, Update, Send/Share, Delete.
- Connect ChatGPT or Claude by pasting one gateway URL.

## Repository layout

| Path                                             | What it is                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| [`gateway/`](gateway/)                           | Express + Prisma (PostgreSQL) service: agent auth, policy evaluation, approvals, audit logs and the dashboard API. |
| [`packages/policy/`](packages/policy/)           | Policy engine (`@gatepoint/policy`, private): the policy DSL, its validation and evaluation. No database code.     |
| [`partner-sdk/`](partner-sdk/)                   | TypeScript SDK (`@gatepoint/sdk`) that agents use to make signed calls through the gateway.                        |
| [`web-ui/`](web-ui/)                             | React + Vite dashboard for managing agents, policies, approvals and tokens.                                        |
| [`create-gatepoint-app/`](create-gatepoint-app/) | Scaffolder (`create-gatepoint-app`) that generates a ready-to-run agent project.                                   |
| [`WEBHOOK_SETUP.md`](WEBHOOK_SETUP.md)           | Webhook notifications for approval decisions.                                                                      |

The project was originally called Conduit. Code, headers, environment variables and npm package names now use Gatepoint. See [Migrating from Conduit](#migrating-from-conduit).

## Quickstart

You need Node.js 24+, pnpm (`corepack enable`) and PostgreSQL. To run Postgres locally with Docker:

```bash
docker run -d --name gatepoint-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
```

### 1. Configure the gateway

```bash
pnpm install    # at the repository root; installs every package
cd gateway
cp .env.example .env
node scripts/generate-admin-token.js   # writes ROOT_ADMIN_TOKEN into .env
```

Then edit `gateway/.env`:

| Variable                                                     | Required      | Notes                                                                                                           |
| ------------------------------------------------------------ | ------------- | --------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                               | Yes           | e.g. `postgresql://postgres:postgres@localhost:5432/postgres`                                                   |
| `JWT_SECRET`                                                 | Yes           | Any long random string; signs agent access tokens.                                                              |
| `ROOT_ADMIN_TOKEN`                                           | Yes           | Set by `generate-admin-token.js`. Server-side admin credential (used to create tenants); keep it secret.        |
| `OPENAI_API_KEY`                                             | Yes           | Used for dashboard summaries. The gateway will not start without a value. Not in `.env.example` yet, so add it. |
| `VAULT_KEK_V1`                                               | In production | Key that encrypts stored OAuth credentials: 32 random bytes, base64 (`openssl rand -base64 32`).                |
| `PORT`                                                       | No            | Defaults to `3000`.                                                                                             |
| `CORS_ORIGINS`                                               | No            | Defaults to `http://localhost:5173` (the web UI dev server).                                                    |
| `GW_CA_ED25519_PRIVATE_B64` / `GW_CA_ED25519_PUBLIC_B64`     | No            | Gateway CA key pair (standard Base64) for issuing agent certificates.                                           |
| `WEBHOOK_URL` / `WEBHOOK_SECRET`                             | No            | See [WEBHOOK_SETUP.md](WEBHOOK_SETUP.md).                                                                       |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`                  | No            | Google OAuth web client for "Connect Gmail" (see below). Unset: the Google connection routes answer 503.        |
| `GOOGLE_REDIRECT_URI`                                        | No            | Defaults to `http://localhost:3000/v1/connections/google/callback`. Must match the client's redirect URI.       |
| `GOOGLE_AUTH_URL` / `GOOGLE_TOKEN_URL` / `GOOGLE_REVOKE_URL` | No            | Google's OAuth endpoints by default. Override only to point at a stand-in (the tests do); https in production.  |
| `WEB_APP_URL`                                                | No            | Web UI base URL the browser returns to after connecting. Defaults to the first `CORS_ORIGINS` entry.            |
| `CONNECTOR_MODE`                                             | No            | `real` (default) calls Gmail with users' connections; `fake` uses an in-memory demo mailbox per connection.     |
| `GMAIL_API_URL`                                              | No            | Gmail REST API base URL. Override only to point at a stand-in (the tests do); https in production.              |
| Other settings (`TRUST_PROXY`, `RATE_LIMIT_*`, ...)          | No            | See the comments in `.env.example`.                                                                             |

### 2. Create the database schema and run the gateway

```bash
pnpm exec prisma generate
pnpm exec prisma migrate deploy   # creates the schema, or applies new migrations
pnpm dev                          # http://localhost:3000
```

`prisma migrate deploy` applies the migrations in `prisma/migrations/`, starting with the `0_init` baseline on an empty database. Run it again after you pull changes that add migrations. Do not use `prisma db push`: it skips the hand-written SQL in the migrations (such as the partial unique index on enabled policy versions) and records no migration history.

#### Databases created before the baseline migration

`0_init` was added after databases already existed, so on those databases it must be marked as applied rather than run. Otherwise `migrate deploy` fails with `type "ApprovalStatus" already exists` (P3018) or `The database schema is not empty` (P3005). Run these commands once from `gateway/`, with `DATABASE_URL` pointing at that database. Then use `migrate deploy` as usual.

- **The database has migration history** (a `_prisma_migrations` table, from earlier `migrate deploy` runs):

  ```bash
  pnpm exec prisma migrate resolve --applied 0_init
  pnpm exec prisma migrate deploy
  ```

  If `migrate deploy` already failed on `0_init`, nothing was changed, because the first statement failed. Run `pnpm exec prisma migrate resolve --rolled-back 0_init` first, then the two commands above.

- **The database was created with `prisma db push`** (no `_prisma_migrations` table) and is up to date with `schema.prisma`: mark the migrations whose changes `db push` already made as applied, then deploy the rest. `20261103120000_policy_single_enabled_version` is left to run, because `db push` cannot create its partial index:

  ```bash
  pnpm exec prisma migrate resolve --applied 0_init
  pnpm exec prisma migrate resolve --applied 20240919120000_policy_metadata
  pnpm exec prisma migrate resolve --applied 20261102120000_approval_decided_by
  pnpm exec prisma migrate resolve --applied 20261104120000_drop_dashboard_assistant
  pnpm exec prisma migrate deploy
  ```

  If the database is behind `schema.prisma`, run `pnpm exec prisma db push` once first to bring it up to date.

Check that it is up:

```bash
curl http://localhost:3000/health
```

### 3. Run the web UI

```bash
cd web-ui
pnpm dev             # http://localhost:5173
```

Open `http://localhost:5173/dashboard`, sign up, and create an agent. The web UI expects the gateway at `http://localhost:3000`; set `VITE_API_URL` (see `web-ui/.env.example`) to point it elsewhere.

### Run with Docker

To run Postgres, the gateway and the web UI together instead:

```bash
docker compose up --build
```

The gateway is at `http://localhost:3000` and the web UI at `http://localhost:5173`. Open `http://localhost:5173/dashboard` and sign up to create your first tenant. Root admin calls use the `ROOT_ADMIN_TOKEN` set in `docker-compose.yml`. `OPENAI_API_KEY` defaults to a placeholder, so dashboard summaries fail; to use them, set `GATEPOINT_OPENAI_API_KEY` in your shell before `docker compose up`.

All credentials in `docker-compose.yml` are dev-only placeholders. Change them if the stack is reachable by anyone else, and never use them in production. On startup the gateway runs `prisma migrate deploy` (see step 2), which creates the schema on a new volume and applies new migrations after you pull. Older images created the schema with `db push`, so if the gateway exits at startup with error P3005, either run `docker compose down -v` (this deletes the database volume) and start again, or mark the existing migrations as applied as described in [Databases created before the baseline migration](#databases-created-before-the-baseline-migration).

### Connect Gmail (Google OAuth)

Users connect their own Gmail account; the gateway keeps the refresh token in its credential vault and makes the Gmail calls itself, so agents never hold Google credentials. To try it with a real account, create a Google OAuth client once:

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (or pick one).
2. **APIs & Services > Library**: enable the **Gmail API**.
3. **Google Auth Platform** (the OAuth consent screen): click **Get started**, enter an app name and support email, choose audience **External**, and finish. Leave the publishing status on **Testing**.
4. **Audience > Test users**: add the Google account you will connect. In Testing mode only test users can consent, and Google shows a "Google hasn't verified this app" warning: choose **Continue**.
5. **Data Access > Add or remove scopes**: add `.../auth/gmail.readonly`, `.../auth/gmail.compose` and `.../auth/gmail.send` (plus `openid` and `email`). These are the scopes the Gmail connector's actions need; the gateway requests exactly these.
6. **Clients > Create client**: application type **Web application**, and under **Authorized redirect URIs** add `http://localhost:3000/v1/connections/google/callback` (or your `GOOGLE_REDIRECT_URI`, character for character). No JavaScript origins are needed.
7. Copy the client ID and secret into `gateway/.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, make sure `VAULT_KEK_V1` is set, run `pnpm --filter @gatepoint/gateway exec prisma migrate deploy`, and restart the gateway.

Refresh tokens for an External app in Testing mode expire after 7 days; the connection then shows status `ERROR` (`invalid_grant`) and has to be reconnected. An **Internal** app avoids that, but needs your own Google Workspace organization. Publishing an External app for other users requires Google's verification, including a security assessment for the restricted Gmail scopes.

The flow is a browser navigation, not an API call: while signed in to the web UI, open `http://localhost:3000/v1/connections/google/start` in the same browser (a **Connect Gmail** button in the web UI comes later). It redirects to Google's consent screen; afterwards Google sends the browser to the gateway's callback, which stores the connection and redirects to `WEB_APP_URL/connections?connected=gmail`, or to `?error=<code>&connector=gmail` if nothing was stored (`invalid_state`, `state_expired`, `access_denied`, `no_refresh_token`, `scope_not_granted`, ...). `GET /v1/dashboard/connections` lists the tenant's connections (no secrets); `DELETE /v1/dashboard/connections/:connectionId` (the owner or an ADMIN) revokes the token at Google and deletes it from the vault.

### Connect an agent over MCP

The gateway is an MCP server at `http://localhost:3000/mcp` (streamable HTTP, stateless). An agent authenticates with an agent grant: a token that lets one agent act for one user, with that user's Gmail connection and under the tenant's rules. While signed in to the web UI, create one for an agent (it is shown once; only its hash is stored):

```bash
curl -X POST http://localhost:3000/v1/dashboard/agents/<agentId>/grants -H "X-Root-Admin-Token: <your session token>"
```

The response has the `token` (`gp_agt_...`) and a ready-made `claude_code_command`. For Claude Code:

```bash
claude mcp add --transport http gatepoint http://localhost:3000/mcp --header "Authorization: Bearer gp_agt_..."
```

`tools/list` shows the Gmail actions the user's connection has scopes for and the agent's connector policies do not block outright (`gmail_search_messages`, `gmail_get_message`, `gmail_create_draft`, `gmail_forward`); a user who has not connected Gmail sees none. Every `tools/call` goes through `executeAction`, so a hidden tool called by name is still denied. A call that needs approval returns `{ "status": "approval_pending", "approval_id": "..." }` without running. `GET /v1/dashboard/agents/<agentId>/grants` lists your grants (an ADMIN sees everyone's) and `DELETE /v1/dashboard/agents/<agentId>/grants/<grantId>` revokes one (the owner or an ADMIN); a revoked or unknown token gets `401` with `WWW-Authenticate: Bearer`. Sign-in with OAuth (for claude.ai and ChatGPT connectors) comes later.

## How it works

### Agents and signed requests

Each agent has an Ed25519 key pair; the private key never leaves the agent. Registering an agent requires a tenant API key. After that, the agent authenticates with a challenge/response (`/v1/auth/challenge`, `/v1/auth/verify`) to get a short-lived bearer token. Every tool call to `/v1/call` must also carry an Ed25519 signature over the request (`X-Gatepoint-Date`, `X-Gatepoint-Nonce`, `X-Gatepoint-Signature`, `X-Gatepoint-Alg`), so a stolen bearer token alone is not enough to make calls.

### Policies, approvals and audit

Policies are deterministic JSON documents evaluated on both the request and the response of a tool call. They can `deny` a call, `require_approval` (the call waits until a human approves or denies it in the dashboard), or `redact` fields in the response using JSONPath. Only humans create, edit, enable or disable policies, from the dashboard. Agents can only read them, via `GET /v1/policies`. Calls, decisions and admin actions are written to an audit log.

### Connector actions

For connector actions (`gmail.search_messages`, `gmail.get_message`, `gmail.create_draft`, `gmail.forward`) the gateway runs the upstream call itself (`gateway/src/pipeline/executeAction.ts`, called by the MCP server's `tools/call`). It validates the agent's arguments with the action's schema, picks the user's active Gmail connection with the needed scopes, and computes policy facts such as `$.derived.external_recipients` from the arguments and the tenant's `verifiedDomains`: agents cannot supply facts. Only policies with `scope.surface: "connector"` apply, and with none the call is denied. A `deny` or `require_approval` decision records the call (`DENIED` or `APPROVAL_PENDING` with a pending approval) without running it. An allowed call runs, response rules redact or withhold the result, and the outcome is recorded on the `ToolCall` and in the audit log.

### Credentials

- **Root admin token** (`ROOT_ADMIN_TOKEN`): server-side admin credential, used to create tenants. Never ship it to agents or browsers.
- **Tenant API keys**: register agents. Random 32-byte keys, stored bcrypt-hashed, compared in constant time, with optional expiry. Generate one from the dashboard's **Connect partner SDK** card.
- **Credential vault**: OAuth refresh tokens the gateway holds for a tenant are stored encrypted (AES-256-GCM with a per-record key, wrapped by `VAULT_KEK_V1`) and bound to their tenant and owner, so a row copied elsewhere does not decrypt. Keep the key out of the database and its backups; losing it makes stored credentials unreadable.
- **User connections**: when a user connects Gmail, only the refresh token is kept, in the vault, under the `Connection` row it belongs to. Access tokens are fetched from Google when the gateway needs one, cached in memory for at most 50 minutes, and never stored or logged. The OAuth flow uses PKCE and a one-time `state` bound to the signed-in user, valid for 10 minutes.
- **Agent grants** (`gp_agt_...`): the MCP bearer token for one agent acting for one user. Shown once, stored as a sha256 hash, compared in constant time, revocable from the dashboard. It stops working when it is revoked, its agent is deleted or its user leaves the tenant.
- **Personal access tokens**: short-lived tokens issued from the dashboard for development CLIs, so you don't have to hand out long-lived tenant API keys. Each token is shown once.

## Using the partner SDK

`GatepointAgent` registers the agent on first use, handles certificates and signs every request:

```ts
import { promises as fs } from "node:fs";
import { GatepointAgent } from "@gatepoint/sdk";

const privateKey = (await fs.readFile(process.env.AGENT_PRIVATE_KEY_PATH!, "utf8")).trim();

const agent = new GatepointAgent({
  baseUrl: process.env.BASE_URL!,
  tenantId: process.env.TENANT_ID!,
  agentId: process.env.AGENT_ID!,
  agentPrivateKey: privateKey,
  tenantApiKey: process.env.TENANT_API_KEY!,
});

const result = await agent.http("https://example.org");
console.log(result.status, result.data.response?.status);
```

Pass `{ autoRegister: false }` to manage registration yourself with `await agent.register()`.

To route existing `fetch` code through the gateway, import `@gatepoint/sdk/fetch-auto`. It wraps the global `fetch` so calls get policy checks, approvals and response reporting. Attach policy metadata with a `gatepoint` field on the request init:

```ts
import "@gatepoint/sdk/fetch-auto";

const response = await fetch("https://api.example.com/orders", {
  method: "POST",
  body: JSON.stringify(payload),
  headers: { "content-type": "application/json" },
  gatepoint: { intent: "create_order", meta: { source: "checkout_flow" } },
});

console.log(response.gatepoint.call.status);
```

`fetch-auto` reads the same variables as the examples above (`BASE_URL`, `TENANT_ID`, `AGENT_ID`, `TENANT_API_KEY`, `AGENT_PRIVATE_KEY_PATH`). Set `GATEPOINT_ENV_FILE` to load them from a specific `.env` file, and `GATEPOINT_FUNCTION_PROXY=1` to route registered class methods through the gateway.

Agents can read their policies with `client.listPolicies({ policyId, toolId, agentId, includeDisabled })`.

## Scaffolding an agent project

The packages are not on npm yet, so run the scaffolder from a repository checkout:

```bash
pnpm install && pnpm build   # at the repository root; builds the SDK
pnpm exec create-gatepoint-app
```

The CLI asks for a project name, the gateway URL and how to authenticate (a tenant API key or a personal access token), then optionally an agent name and a starter template. It generates an Ed25519 key pair locally, registers the agent with the gateway, writes a `.env` and starter code that uses the SDK, and installs dependencies. From a checkout, the generated project depends on the local SDK through a `file:` path. Once the packages are published, `npx create-gatepoint-app` works without a checkout, and the project depends on the `@gatepoint/sdk` release the CLI was published with.

## Migrating from Conduit

Most code written against the Conduit names keeps working. The package names are the exception: install `@gatepoint/sdk` and update imports.

| Before                                                                                                                                                               | Now                                                              | Old name still works?                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ConduitAgent`, `createConduitAgent`, `ConduitClient`, `ConduitHttpError`, `ConduitFetchError`, `ConduitFunctionError`, `resetConduitFetch` and the `Conduit*` types | `GatepointAgent`, `createGatepointAgent`, `GatepointClient`, ... | Yes, as deprecated aliases. Thrown errors now report `name` as `Gatepoint*`.                                                                                                                                                                                                                           |
| `fetch(url, { conduit: {...} })` and `response.conduit`                                                                                                              | `{ gatepoint: {...} }` and `response.gatepoint`                  | Yes. `gatepoint` wins when both are set.                                                                                                                                                                                                                                                               |
| `X-Conduit-Date`, `X-Conduit-Nonce`, `X-Conduit-Signature`, `X-Conduit-Alg`                                                                                          | `X-Gatepoint-*`                                                  | Yes, the gateway accepts either set. The header names are part of the signed payload, so a request must use one set consistently; sending both with different values is rejected with `400 conflicting_signature_headers`. Upgrade the gateway before the SDK: older gateways only read `X-Conduit-*`. |
| `CONDUIT_*` environment variables (`CONDUIT_ENV_FILE`, `CONDUIT_FUNCTION_PROXY`, `CONDUIT_SDK_DIR`, `CONDUIT_BASE_URL`, `CONDUIT_DEBUG`, ...)                        | `GATEPOINT_*`                                                    | Yes, with a one-time deprecation warning.                                                                                                                                                                                                                                                              |
| Webhook `User-Agent: Conduit-Gateway/1.0`                                                                                                                            | `Gatepoint-Gateway/1.0`                                          | No. Verify webhooks with `X-Webhook-Signature`, not the user agent.                                                                                                                                                                                                                                    |
| npm packages `conduit` (SDK), `create-agent-gateway-app` (scaffolder)                                                                                                | `@gatepoint/sdk`, `create-gatepoint-app`                         | No. Change imports from `conduit` and `conduit/*` to `@gatepoint/sdk` and `@gatepoint/sdk/*`. The `conduit` package on npm is unrelated to this project.                                                                                                                                               |
| `conduit-integrate-agent` CLI                                                                                                                                        | `gatepoint-integrate-agent`                                      | No. It recognises an existing `conduit/fetch-auto` import and does not add a second one.                                                                                                                                                                                                               |
| `.conduit/conduit-function-proxy.*` written by `conduit-integrate-agent`                                                                                             | `.gatepoint/gatepoint-function-proxy.*`                          | An existing `.conduit/` bootstrap is reused.                                                                                                                                                                                                                                                           |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks and PR conventions, and the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE).
