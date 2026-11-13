# Gatepoint

Gatepoint is a governance gateway between AI agents and the tools they use. Agents send tool calls through the gateway instead of calling tools directly. The gateway checks each call against your policies, holds risky calls until a human approves them, redacts sensitive data in responses, and records an audit trail of every call.

> **Status: early.** Gatepoint is being rebuilt as an MCP-first gateway. Expect breaking changes on `main`.

## Set up with a coding agent

Using Claude Code, Codex, Cursor or another coding agent? Paste this into it:

```text
Set up Gatepoint for me: https://raw.githubusercontent.com/Aditya292248/gatePoint-Prod/main/docs/setup/AGENT_SETUP.md
```

While the repository is private, that link only works for people with access, and agents usually can't fetch it. Clone the repository first (step 2 of the guide), then paste `Set up Gatepoint for me: docs/setup/AGENT_SETUP.md` from inside the clone.

The agent follows [`docs/setup/AGENT_SETUP.md`](docs/setup/AGENT_SETUP.md): it checks the prerequisites, generates the secrets into `.env` without showing them, starts the Docker stack with a demo mailbox, connects itself over MCP and checks that it can list the tools. It stops and hands over at the steps only you can do, such as creating the Google OAuth client and typing its secret. A running Gatepoint web UI serves the same guide at `<web UI URL>/setup.md` (and an index for agents at `/llms.txt`), so `Set up Gatepoint for me: <url>/setup.md` works too. ChatGPT and claude.ai can't run the setup; they connect to a running Gatepoint by pasting its `/mcp` URL.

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
| [`examples/inbox-agent/`](examples/inbox-agent/) | Demo MCP agent that falls for a prompt injection in a seeded fake mailbox; the gateway blocks the forwards.        |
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

| Variable                                                     | Required      | Notes                                                                                                             |
| ------------------------------------------------------------ | ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                               | Yes           | e.g. `postgresql://postgres:postgres@localhost:5432/postgres`                                                     |
| `JWT_SECRET`                                                 | Yes           | Any long random string; signs agent access tokens.                                                                |
| `ROOT_ADMIN_TOKEN`                                           | Yes           | Set by `generate-admin-token.js`. Server-side admin credential (used to create tenants); keep it secret.          |
| `OPENAI_API_KEY`                                             | Yes           | Used for dashboard summaries. The gateway will not start without a value. Not in `.env.example` yet, so add it.   |
| `VAULT_KEK_V1`                                               | In production | Key that encrypts stored OAuth credentials: 32 random bytes, base64 (`openssl rand -base64 32`).                  |
| `PORT`                                                       | No            | Defaults to `3000`.                                                                                               |
| `CORS_ORIGINS`                                               | No            | Defaults to `http://localhost:5173` (the web UI dev server).                                                      |
| `GW_CA_ED25519_PRIVATE_B64` / `GW_CA_ED25519_PUBLIC_B64`     | No            | Gateway CA key pair (standard Base64) for issuing agent certificates.                                             |
| `WEBHOOK_URL` / `WEBHOOK_SECRET`                             | No            | See [WEBHOOK_SETUP.md](WEBHOOK_SETUP.md).                                                                         |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`                  | No            | Google OAuth web client for Google sign-in and "Connect Gmail" (see below). Unset: those routes answer 503.       |
| `GOOGLE_REDIRECT_URI`                                        | No            | Defaults to `http://localhost:3000/v1/connections/google/callback`. Must match the client's redirect URI.         |
| `GOOGLE_SIGNIN_REDIRECT_URI`                                 | No            | Defaults to `/v1/portal/google/callback` on `GOOGLE_REDIRECT_URI`'s host. Also a redirect URI of the client.      |
| `GOOGLE_AUTH_URL` / `GOOGLE_TOKEN_URL` / `GOOGLE_REVOKE_URL` | No            | Google's OAuth endpoints by default. Override only to point at a stand-in (the tests do); https in production.    |
| `GOOGLE_JWKS_URL`                                            | No            | Google's keys for checking sign-in id_tokens. Override only to point at a stand-in (the tests do).                |
| `WEB_APP_URL`                                                | No            | Web UI base URL (consent screen, return after connecting). Defaults to the first `CORS_ORIGINS` entry.            |
| `PUBLIC_BASE_URL`                                            | In production | Where MCP clients reach the gateway; OAuth tokens are bound to `<this>/mcp`. Defaults to `http://localhost:PORT`. |
| `CONNECTOR_MODE`                                             | No            | `real` (default) calls Gmail with users' connections; `fake` uses an in-memory demo mailbox per connection.       |
| `GOOGLE_SIGNIN_FAKE`                                         | No            | `true`: without a Google client, "Continue with Google" signs everyone in as one demo user. Tests and demos only. |
| `GMAIL_API_URL`                                              | No            | Gmail REST API base URL. Override only to point at a stand-in (the tests do); https in production.                |
| Other settings (`TRUST_PROXY`, `RATE_LIMIT_*`, ...)          | No            | See the comments in `.env.example`.                                                                               |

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

The gateway is at `http://localhost:3000` and the web UI at `http://localhost:5173`. The web UI's nginx also proxies the gateway on its own origin (`/v1`, `/mcp` and the OAuth endpoints), and the web bundle calls the API there (`VITE_API_URL=/`), so one origin serves everything; that is what the [tunnel](#connect-claude-or-chatgpt-through-a-tunnel) exposes. Open `http://localhost:5173/dashboard` and sign up to create your first tenant. Root admin calls use the `ROOT_ADMIN_TOKEN` set in `docker-compose.yml`. `OPENAI_API_KEY` defaults to a placeholder, so dashboard summaries fail; to use them, set `GATEPOINT_OPENAI_API_KEY` in your shell before `docker compose up`.

All credentials in `docker-compose.yml` are dev-only placeholders. Change them if the stack is reachable by anyone else, and never use them in production. On startup the gateway runs `prisma migrate deploy` (see step 2), which creates the schema on a new volume and applies new migrations after you pull. Older images created the schema with `db push`, so if the gateway exits at startup with error P3005, either run `docker compose down -v` (this deletes the database volume) and start again, or mark the existing migrations as applied as described in [Databases created before the baseline migration](#databases-created-before-the-baseline-migration).

### Sign in with Google

The sign-in page and the MCP consent screen offer **Continue with Google** next to email and password. It is OpenID Connect (authorization code with PKCE, a one-time `state` and `nonce`, scopes `openid email profile` only) and uses the same Google OAuth client as **Connect Gmail** below; signing in grants no Gmail access. Add a second **Authorized redirect URI** to that client: the Connect Gmail one with the path `/v1/portal/google/callback`, e.g. `http://localhost:3000/v1/portal/google/callback` (set `GOOGLE_SIGNIN_REDIRECT_URI` to use another one). Both callbacks must be on the host the browser uses for the gateway's API, where the session cookies live: `localhost` for local development, even when MCP clients reach the gateway through a tunnel (`PUBLIC_BASE_URL`), and the tunnel URL when the web UI is served from the tunnel too.

`GET /v1/portal/google/start?return_to=<path>` redirects to Google and binds the attempt to the browser with a short-lived cookie. The callback verifies the id_token (Google's signing keys, issuer, audience, expiry, nonce), sets the same `gp_session` and `gp_csrf` cookies as a password sign-in and redirects to `WEB_APP_URL<path>` (default `/dashboard`). Accounts are matched like this:

- a user already linked to that Google account signs in;
- otherwise, only when Google reports the email as verified, a new user and workspace are created (as with sign-up);
- an existing password account with the same email is not linked (`account_conflict`): sign-up does not verify email addresses, so whoever created that account may not own the address, and their password would keep working. Sign in with the password instead;
- an unverified email never links to, creates or signs in to an account.

On failure the browser lands on `WEB_APP_URL/dashboard?google_error=<code>` (`invalid_state`, `state_expired`, `access_denied`, `email_not_verified`, `account_conflict`, `invalid_id_token`, ...) and no session is created. `return_to` follows the same rules as for **Connect Gmail** (`400 invalid_return_to` for anything but a relative path). Accounts created this way have no password.

Without a Google client, `GOOGLE_SIGNIN_FAKE=true` makes **Continue with Google** skip Google and sign in as a fixed demo user (`demo@gatepoint.invalid`), so tests and the compose stack work offline. Anyone who can reach such a gateway can sign in as that user, so it is a separate switch from `CONNECTOR_MODE=fake` and should never be set on a gateway others can reach. Two tabs starting Google sign-in at the same time share one browser binding, so the first one fails with `invalid_state`; start again from one tab.

### Connect Gmail (Google OAuth)

Users connect their own Gmail account; the gateway keeps the refresh token in its credential vault and makes the Gmail calls itself, so agents never hold Google credentials. To try it with a real account, create a Google OAuth client once:

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (or pick one).
2. **APIs & Services > Library**: enable the **Gmail API**.
3. **Google Auth Platform** (the OAuth consent screen): click **Get started**, enter an app name and support email, choose audience **External**, and finish. Leave the publishing status on **Testing**.
4. **Audience > Test users**: add the Google account you will connect. In Testing mode only test users can consent, and Google shows a "Google hasn't verified this app" warning: choose **Continue**.
5. **Data Access > Add or remove scopes**: add `.../auth/gmail.readonly`, `.../auth/gmail.compose` and `.../auth/gmail.send` (plus `openid` and `email`). These are the scopes the Gmail connector's actions need; the gateway requests exactly these.
6. **Clients > Create client**: application type **Web application**, and under **Authorized redirect URIs** add `http://localhost:3000/v1/connections/google/callback` (or your `GOOGLE_REDIRECT_URI`, character for character) and, for [Sign in with Google](#sign-in-with-google), `http://localhost:3000/v1/portal/google/callback`. No JavaScript origins are needed.
7. Copy the client ID and secret into `gateway/.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, make sure `VAULT_KEK_V1` is set, run `pnpm --filter @gatepoint/gateway exec prisma migrate deploy`, and restart the gateway.

Refresh tokens for an External app in Testing mode expire after 7 days; the connection then shows status `ERROR` (`invalid_grant`) and has to be reconnected. An **Internal** app avoids that, but needs your own Google Workspace organization. Publishing an External app for other users requires Google's verification, including a security assessment for the restricted Gmail scopes.

The flow is a browser navigation, not an API call: while signed in to the web UI, open `http://localhost:3000/v1/connections/google/start` in the same browser, or click **Connect Gmail** on the [consent screen](#connect-claude-chatgpt-or-claude-code-with-one-url) of an MCP client. It redirects to Google's consent screen; afterwards Google sends the browser to the gateway's callback, which stores the connection and redirects to `WEB_APP_URL/connections?connected=gmail`, or to `?error=<code>&connector=gmail` if nothing was stored. `/start?return_to=<path>` returns to that web UI path instead (the consent screen uses it to come back to itself), with the same parameters added; the path must be relative to the web UI (`/connect/consent?request=...`), anything else (`https://...`, `//host`, backslashes) is refused with `400 invalid_return_to`, and the callback only uses the path stored with the state, never one from its own query. Error codes: `invalid_state`, `state_expired`, `access_denied`, `no_refresh_token`, `scope_not_granted`, ... `GET /v1/dashboard/connections` lists the tenant's connections (no secrets); `DELETE /v1/dashboard/connections/:connectionId` (the owner or an ADMIN) revokes the token at Google and deletes it from the vault.

### Connect Slack

Each tenant can install the Gatepoint Slack app in one workspace, so approvals can later be answered from a Slack channel (the approval cards themselves come in a later release). An ADMIN installs it from **Settings > Slack** in the web UI. To try it without a Slack app, run the gateway with `CONNECTOR_MODE=fake`: **Connect Slack** then installs an in-process demo workspace with a few channels, and nothing is sent to Slack.

To use a real workspace, create a Slack app once:

1. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App > From scratch** and pick a workspace to develop in.
2. **OAuth & Permissions > Redirect URLs**: add `<PUBLIC_BASE_URL>/v1/dashboard/slack/callback` (or your `SLACK_REDIRECT_URI`, character for character). Slack wants an https URL here, so for local development use the [tunnel](#connect-claude-or-chatgpt-through-a-tunnel) URL.
3. **OAuth & Permissions > Bot Token Scopes**: add `chat:write` (post approval cards) and `channels:read` (list and check the approval channel). The gateway requests exactly these; it cannot read messages.
4. **Basic Information > App Credentials**: copy the Client ID, Client Secret and Signing Secret into `gateway/.env` as `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` and `SLACK_SIGNING_SECRET`, make sure `VAULT_KEK_V1` is set, run `pnpm --filter @gatepoint/gateway exec prisma migrate deploy`, and restart the gateway.

**Connect Slack** is a browser navigation to `/v1/dashboard/slack/install` (a signed-in ADMIN only). It redirects to Slack's approval screen with a one-time state, which is also set in an HttpOnly cookie scoped to the callback, so the install only completes in the browser that started it. Slack sends the browser to `/v1/dashboard/slack/callback`, which exchanges the code, stores the bot token in the credential vault (never in the database row, logs or any response) and redirects to `WEB_APP_URL/settings?slack=installed`, or to `?slack_error=<code>` if nothing was stored (`invalid_state`, `state_expired`, `access_denied`, `token_exchange_failed`, `scope_not_granted`, `workspace_in_use` (another tenant already installed that Slack workspace; each workspace belongs to one tenant), `not_configured`, ...). Then pick the approval channel; Slack only lets the bot post in channels it was invited to (`/invite @<your app>`). The API: `GET /v1/dashboard/slack` (status, any member), `GET /v1/dashboard/slack/channels`, `PUT /v1/dashboard/slack/channel` with `{ "channel_id": "C..." }` and `DELETE /v1/dashboard/slack` (ADMIN; revokes the token at Slack and deletes it). Requests Slack sends to the gateway (`/v1/slack/*`) are verified with the signing secret over their raw body.

### Connect an agent over MCP

The gateway is an MCP server at `http://localhost:3000/mcp` (streamable HTTP, stateless). An agent authenticates with an agent grant: a token that lets one agent act for one user, with that user's Gmail connection and under the tenant's rules. While signed in to the web UI, create one for an agent (it is shown once; only its hash is stored):

```bash
curl -X POST http://localhost:3000/v1/dashboard/agents/<agentId>/grants -H "X-Root-Admin-Token: <your session token>"
```

The response has the `token` (`gp_agt_...`) and a ready-made `claude_code_command`. For Claude Code:

```bash
claude mcp add --transport http gatepoint http://localhost:3000/mcp --header "Authorization: Bearer gp_agt_..."
```

`tools/list` shows the Gmail actions the user's connection has scopes for and the agent's connector policies do not block outright (`gmail_search_messages`, `gmail_get_message`, `gmail_create_draft`, `gmail_forward`); a user who has not connected Gmail sees none. Every `tools/call` goes through `executeAction`, so a hidden tool called by name is still denied. A call that needs approval returns `{ "status": "approval_pending", "approval_id": "..." }` without running. `GET /v1/dashboard/agents/<agentId>/grants` lists your grants (an ADMIN sees everyone's) and `DELETE /v1/dashboard/agents/<agentId>/grants/<grantId>` revokes one (the owner or an ADMIN); a revoked or unknown token gets `401` with `WWW-Authenticate: Bearer`.

### Connect Claude, ChatGPT or Claude Code with one URL

MCP clients that speak OAuth need nothing but the `/mcp` URL. The gateway is also an OAuth 2.1 authorization server for `/mcp` (discovery, dynamic client registration and client metadata documents, PKCE): the client registers itself and opens `/authorize` in the browser, which sends the user to the web UI's consent screen at `WEB_APP_URL/connect/consent?request=<id>`. There the user:

1. Signs in if they are not signed in yet: **Continue with Google** (a new Google account gets its own workspace), or email and password. Either way the browser comes back to the consent screen afterwards.
2. Sees which app is asking, in which workspace, where they go back to afterwards (with a warning when that is only a local app), and what it could do with each tool under the workspace's current rules ("Can search email", "Will ask you before it can forward an email", "Can't create a draft").
3. Clicks **Connect Gmail** if they have no Gmail connection yet; Google's consent screen returns to the same page. **Allow** stays disabled until Gmail is connected.
4. Clicks **Allow** (or **Deny**); the browser goes back to the app, which exchanges the code for tokens and lists the tools.

For Claude Code against a local gateway, no tunnel is needed:

```bash
claude mcp add --transport http gatepoint http://localhost:3000/mcp
```

then run `/mcp` in Claude Code and choose **Authenticate**. claude.ai and ChatGPT connect from the internet, so they need a public HTTPS URL: see the next section.

Until the rule grid seeds defaults per risk tier, a newly connected app gets only the tools the workspace's tenant-wide connector policies allow (a policy with `"scope": { "agent_id": "*", "tool_id": "*" }`, created with `POST /v1/dashboard/policies`); without one, the consent screen says no tools are set up yet.

### Connect Claude or ChatGPT through a tunnel

`docker-compose.yml` has an optional [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) under the `tunnel` profile: a random `https://<name>.trycloudflare.com` URL, no Cloudflare account needed, in front of the web UI's origin (which proxies the gateway). That one URL serves `/mcp`, the OAuth endpoints and the consent screen.

The tunnel makes your stack reachable by anyone who has the URL, and the default secrets in `docker-compose.yml` are public. Set your own first, in the shell you run compose from (the web proxy also refuses the `X-Root-Admin-Token` header, so the root token only works on `localhost:3000`):

```bash
export GATEPOINT_ROOT_ADMIN_TOKEN=$(openssl rand -hex 32) GATEPOINT_JWT_SECRET=$(openssl rand -hex 32)
```

1. Start the stack with the tunnel:

   ```bash
   docker compose --profile tunnel up -d --build
   ```

2. Read the tunnel URL from its log:

   ```bash
   docker compose logs tunnel | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | head -n 1
   ```

3. Point the gateway at it, and recreate only the gateway (the tunnel keeps its URL):

   ```bash
   export GATEPOINT_PUBLIC_BASE_URL=https://<name>.trycloudflare.com GATEPOINT_WEB_APP_URL=https://<name>.trycloudflare.com
   docker compose --profile tunnel up -d gateway
   ```

4. Add `https://<name>.trycloudflare.com/mcp` to a client, then sign in and click **Allow** on the consent screen:
   - **claude.ai**: Settings → Connectors → **Add custom connector**, paste the URL, then **Connect**.
   - **ChatGPT**: Settings → Apps & Connectors → Advanced settings → turn on **Developer mode**, then create a connector with the URL and OAuth authentication.
   - **Claude Code**: `claude mcp add --transport http gatepoint https://<name>.trycloudflare.com/mcp`, then `/mcp` → **Authenticate**.

What the gateway needs behind the tunnel, all set in `docker-compose.yml`:

- `PUBLIC_BASE_URL` is the tunnel URL: it is the OAuth issuer, and every access token is bound to `<PUBLIC_BASE_URL>/mcp`. A quick tunnel gets a new URL each time the `tunnel` container restarts; repeat steps 2 and 3, and clients sign in again (their old tokens name the old URL).
- `WEB_APP_URL` is the tunnel URL too: `/authorize` sends the browser to `<WEB_APP_URL>/connect/consent`.
- `TRUST_PROXY=loopback, linklocal, uniquelocal` trusts `X-Forwarded-*` from nginx and cloudflared on the compose network only. Per-IP rate limits then see the real client, and requests that reached the tunnel over HTTPS count as secure, so their session cookies are `Secure` while plain-HTTP `localhost` keeps working (`COOKIE_SECURE` stays `false`).
- CORS needs no change: the browser only talks to the tunnel origin (the web bundle calls the API on its own origin, `VITE_API_URL=/`). If you serve the web UI from a different origin than the API, add it to `CORS_ORIGINS`.
- Real Gmail: set `GATEPOINT_GOOGLE_CLIENT_ID`/`GATEPOINT_GOOGLE_CLIENT_SECRET`, set `GATEPOINT_GOOGLE_REDIRECT_URI=https://<name>.trycloudflare.com/v1/connections/google/callback`, and add that URI and `https://<name>.trycloudflare.com/v1/portal/google/callback` (Sign in with Google, on the same host) to the Google client (a new tunnel URL needs new entries). `GATEPOINT_CONNECTOR_MODE=fake` swaps Gmail's API for a demo mailbox, but **Connect Gmail** still signs in with Google, so it needs the Google client as well; without one the consent screen says Gmail can't be connected on this server.

## How it works

### Agents and signed requests

Each agent has an Ed25519 key pair; the private key never leaves the agent. Registering an agent requires a tenant API key. After that, the agent authenticates with a challenge/response (`/v1/auth/challenge`, `/v1/auth/verify`) to get a short-lived bearer token. The signed agent routes (`/v1/auth/certificate`, `GET /v1/policies`, `/v1/agent/keys`) also need an Ed25519 signature over the request (`X-Gatepoint-Date`, `X-Gatepoint-Nonce`, `X-Gatepoint-Signature`, `X-Gatepoint-Alg`), so a stolen bearer token alone is not enough. Agents call tools through the MCP server at `/mcp`, and the gateway runs each call itself (see "Connector actions").

### Policies, approvals and audit

Policies are deterministic JSON documents evaluated on both the request and the response of a tool call. They can `deny` a call, `require_approval` (the call waits until a human approves or denies it in the dashboard), or `redact` fields in the response using JSONPath. Only humans create, edit, enable or disable policies, from the dashboard. Agents can only read them, via `GET /v1/policies`. Calls, decisions and admin actions are written to an audit log.

### Connector actions

For connector actions (`gmail.search_messages`, `gmail.get_message`, `gmail.create_draft`, `gmail.forward`) the gateway runs the upstream call itself (`gateway/src/pipeline/executeAction.ts`, called by the MCP server's `tools/call`). It validates the agent's arguments with the action's schema, picks the user's active Gmail connection with the needed scopes, and computes policy facts such as `$.derived.external_recipients` from the arguments and the tenant's `verifiedDomains`: agents cannot supply facts. With no policy for the tenant, agent and action, the call is denied. A `deny` or `require_approval` decision records the call (`DENIED` or `APPROVAL_PENDING` with a pending approval) without running it. An allowed call runs, response rules redact or withhold the result, and the outcome is recorded on the `ToolCall` and in the audit log.

### Credentials

- **Root admin token** (`ROOT_ADMIN_TOKEN`): server-side admin credential, used to create tenants. Never ship it to agents or browsers.
- **Tenant API keys**: register agents. Random 32-byte keys, stored bcrypt-hashed, compared in constant time, with optional expiry. Generate one from the dashboard's **Connect partner SDK** card.
- **Credential vault**: OAuth refresh tokens the gateway holds for a tenant are stored encrypted (AES-256-GCM with a per-record key, wrapped by `VAULT_KEK_V1`) and bound to their tenant and owner, so a row copied elsewhere does not decrypt. Keep the key out of the database and its backups; losing it makes stored credentials unreadable.
- **User connections**: when a user connects Gmail, only the refresh token is kept, in the vault, under the `Connection` row it belongs to. Access tokens are fetched from Google when the gateway needs one, cached in memory for at most 50 minutes, and never stored or logged. The OAuth flow uses PKCE and a one-time `state` bound to the signed-in user, valid for 10 minutes.
- **Google sign-in**: nothing from Google is stored but the account's `sub` (`PortalUser.googleSub`); the access token from the sign-in exchange is dropped unread. The attempt's `state` is stored hashed, works once, expires after 10 minutes and must match a cookie set on the browser that started it.
- **Agent grants** (`gp_agt_...`): the MCP bearer token for one agent acting for one user. Shown once, stored as a sha256 hash, compared in constant time, revocable from the dashboard. It stops working when it is revoked, its agent is deleted or its user leaves the tenant.
- **Personal access tokens**: short-lived tokens issued from the dashboard for development CLIs, so you don't have to hand out long-lived tenant API keys. Each token is shown once.

## Using the partner SDK

The SDK registers an agent, signs its requests and manages its keys. Tool calls go through the MCP server at `/mcp`, not the SDK. `GatepointAgent` registers the agent on first use and issues it a short-lived certificate:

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

await agent.ready();
const { keys } = await agent.getClient().listKeys();
```

Pass `{ autoRegister: false }` to manage registration yourself with `await agent.register()`.

Agents can read their policies with `client.listPolicies({ policyId, toolId, agentId, includeDisabled })` and revoke a key with `client.revokeKey(keyId, reason)`.

## Scaffolding an agent project

The packages are not on npm yet, so run the scaffolder from a repository checkout:

```bash
pnpm install && pnpm build   # at the repository root; builds the SDK
pnpm exec create-gatepoint-app
```

The CLI asks for a project name, the gateway URL and how to authenticate (a tenant API key or a personal access token), then optionally an agent name and a starter template. It generates an Ed25519 key pair locally, registers the agent with the gateway, writes a `.env` and starter code that uses the SDK, and installs dependencies. From a checkout, the generated project depends on the local SDK through a `file:` path. Once the packages are published, `npx create-gatepoint-app` works without a checkout, and the project depends on the `@gatepoint/sdk` release the CLI was published with.

## Migrating from Conduit

Most code written against the Conduit names keeps working. The package names are the exception: install `@gatepoint/sdk` and update imports.

| Before                                                                                                              | Now                                                              | Old name still works?                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ConduitAgent`, `createConduitAgent`, `ConduitClient`, `ConduitHttpError` and the `Conduit*` types                  | `GatepointAgent`, `createGatepointAgent`, `GatepointClient`, ... | Yes, as deprecated aliases. Thrown errors now report `name` as `Gatepoint*`.                                                                                                                                                                                                                           |
| `X-Conduit-Date`, `X-Conduit-Nonce`, `X-Conduit-Signature`, `X-Conduit-Alg`                                         | `X-Gatepoint-*`                                                  | Yes, the gateway accepts either set. The header names are part of the signed payload, so a request must use one set consistently; sending both with different values is rejected with `400 conflicting_signature_headers`. Upgrade the gateway before the SDK: older gateways only read `X-Conduit-*`. |
| `CONDUIT_*` environment variables (`CONDUIT_ENV_FILE`, `CONDUIT_SDK_DIR`, `CONDUIT_BASE_URL`, `CONDUIT_DEBUG`, ...) | `GATEPOINT_*`                                                    | Yes, with a one-time deprecation warning.                                                                                                                                                                                                                                                              |
| Webhook `User-Agent: Conduit-Gateway/1.0`                                                                           | `Gatepoint-Gateway/1.0`                                          | No. Verify webhooks with `X-Webhook-Signature`, not the user agent.                                                                                                                                                                                                                                    |
| npm packages `conduit` (SDK), `create-agent-gateway-app` (scaffolder)                                               | `@gatepoint/sdk`, `create-gatepoint-app`                         | No. Change imports from `conduit` to `@gatepoint/sdk`. The `conduit` package on npm is unrelated to this project.                                                                                                                                                                                      |
| `conduit-integrate-agent` CLI                                                                                       | `gatepoint-integrate-agent`                                      | No. It recognises an existing `conduit/fetch-auto` import and does not add a second one.                                                                                                                                                                                                               |
| `.conduit/conduit-function-proxy.*` written by `conduit-integrate-agent`                                            | `.gatepoint/gatepoint-function-proxy.*`                          | An existing `.conduit/` bootstrap is reused.                                                                                                                                                                                                                                                           |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks and PR conventions, and the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE).
