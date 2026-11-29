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
| [`packages/connectors/`](packages/connectors/)   | Connector actions (`@gatepoint/connectors`): Gmail's actions, their schemas, and the fake demo mailbox.            |
| [`web-ui/`](web-ui/)                             | React + Vite dashboard for managing agents, policies, approvals and tokens.                                        |
| [`examples/inbox-agent/`](examples/inbox-agent/) | Demo MCP agent that falls for a prompt injection in a seeded fake mailbox; the gateway blocks the forwards.        |
| [`scripts/setup/`](scripts/setup/)               | The setup helpers the Quickstart runs: preflight checks, `.env` with generated secrets, a demo workspace.          |
| [`WEBHOOK_SETUP.md`](WEBHOOK_SETUP.md)           | Webhook notifications for approval decisions.                                                                      |

The project was originally called Conduit. Code, headers, environment variables and npm package names now use Gatepoint. See [Migrating from Conduit](#migrating-from-conduit).

## Quickstart

You need Node.js 24+, pnpm (`corepack enable`) and Docker with Compose v2, running. Every command in this Quickstart works as written in bash, zsh and Windows PowerShell. Run them from a fresh clone, in this order:

```bash
git clone https://github.com/Aditya292248/gatePoint-Prod.git gatepoint
cd gatepoint
pnpm install                        # the workspace; running from source and the tests need it
node scripts/setup/preflight.mjs    # Node, git, Docker and free ports 3000 and 5173
node scripts/setup/env.mjs          # writes .env with generated secrets (never printed)
docker compose up -d --build        # Postgres, the gateway and the web UI; the first build takes minutes
node scripts/setup/demo.mjs         # a demo workspace with a fake mailbox and an agent token
```

Then open `http://localhost:5173/dashboard` and sign in with the account in `.gatepoint/demo-account.txt`. `docker compose down` stops the stack and keeps the data.

- **A port is taken** (preflight fails on 3000 or 5173): `node scripts/setup/env.mjs --set GATEPOINT_GATEWAY_PORT=3100 --set GATEPOINT_WEB_PORT=5273`, then continue with `docker compose up -d --build`. The URLs follow the ports.
- **`Cannot find module ...scripts/setup/...` (`MODULE_NOT_FOUND`)**: the checkout is older than these scripts, or you are not in the repository root. Run `git pull` (or clone again), then `pnpm install`, and start over from the top.
- **`demo.mjs` cannot reach the gateway**: wait until `docker compose ps` shows the gateway `healthy`, then run it again.

To let a coding agent do all of this, see [Set up with a coding agent](#set-up-with-a-coding-agent).

### Run from source

To work on the gateway or the web UI, run them outside Docker. You need PostgreSQL; to run it with Docker:

```bash
docker run -d --name gatepoint-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
```

#### 1. Configure the gateway

From the repository root, after `pnpm install`:

```bash
cd gateway
cp .env.example .env
node scripts/generate-admin-token.js   # writes ROOT_ADMIN_TOKEN, and VAULT_KEK_V1 if empty, into .env
```

Then edit `gateway/.env`:

| Variable                                                     | Required      | Notes                                                                                                                                                       |
| ------------------------------------------------------------ | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                               | Yes           | e.g. `postgresql://postgres:postgres@localhost:5432/postgres`                                                                                               |
| `ROOT_ADMIN_TOKEN`                                           | Yes           | Set by `generate-admin-token.js`. Server-side admin credential (used to create tenants); keep it secret.                                                    |
| `OPENAI_API_KEY`                                             | Yes           | Used for dashboard summaries. The gateway will not start without a value; `.env.example` has a placeholder that starts it, summaries need a real key.       |
| `VAULT_KEK_V1`                                               | Yes           | Key that encrypts stored OAuth credentials: 32 random bytes, base64. `generate-admin-token.js` fills it when empty and never replaces it.                   |
| `PORT`                                                       | No            | Defaults to `3000`.                                                                                                                                         |
| `CORS_ORIGINS`                                               | No            | Defaults to `http://localhost:5173` (the web UI dev server).                                                                                                |
| `GW_CA_ED25519_PRIVATE_B64` / `GW_CA_ED25519_PUBLIC_B64`     | No            | Ed25519 key (32-byte seed, Base64) that signs decision-log checkpoints; the public key is optional and must match. Unset: the checkpoint routes answer 503. |
| `WEBHOOK_URL` / `WEBHOOK_SECRET`                             | No            | See [WEBHOOK_SETUP.md](WEBHOOK_SETUP.md).                                                                                                                   |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`                  | No            | Google OAuth web client for Google sign-in and "Connect Gmail" (see below). Unset: those routes answer 503.                                                 |
| `GOOGLE_REDIRECT_URI`                                        | No            | Defaults to `http://localhost:3000/v1/connections/google/callback`. Must match the client's redirect URI.                                                   |
| `GOOGLE_SIGNIN_REDIRECT_URI`                                 | No            | Defaults to `/v1/portal/google/callback` on `GOOGLE_REDIRECT_URI`'s host. Also a redirect URI of the client.                                                |
| `GOOGLE_AUTH_URL` / `GOOGLE_TOKEN_URL` / `GOOGLE_REVOKE_URL` | No            | Google's OAuth endpoints by default. Override only to point at a stand-in (the tests do); https in production.                                              |
| `GOOGLE_JWKS_URL`                                            | No            | Google's keys for checking sign-in id_tokens. Override only to point at a stand-in (the tests do).                                                          |
| `WEB_APP_URL`                                                | No            | Web UI base URL (consent screen, return after connecting). Defaults to the first `CORS_ORIGINS` entry.                                                      |
| `PUBLIC_BASE_URL`                                            | In production | Where MCP clients reach the gateway; OAuth tokens are bound to `<this>/mcp`. Defaults to `http://localhost:PORT`.                                           |
| `CONNECTOR_MODE`                                             | No            | `real` (default) calls Gmail with users' connections; `fake` uses an in-memory demo mailbox per connection.                                                 |
| `GOOGLE_SIGNIN_FAKE`                                         | No            | `true`: without a Google client, "Continue with Google" signs everyone in as one demo user. Tests and demos only.                                           |
| `GMAIL_API_URL`                                              | No            | Gmail REST API base URL. Override only to point at a stand-in (the tests do); https in production.                                                          |
| `DATABASE_LISTEN_URL`                                        | No            | Direct or session-mode Postgres URL that wakes calls held for approval (never a transaction-mode pooler).                                                   |
| `APPROVAL_HOLD_MS` / `APPROVAL_EXPIRY_MS`                    | No            | How long an "Ask me" call is held open (default 45 s) and how long a reviewer has to decide (default 15 min).                                               |
| Other settings (`TRUST_PROXY`, `RATE_LIMIT_*`, ...)          | No            | See the comments in `.env.example`.                                                                                                                         |

#### 2. Create the database schema and run the gateway

```bash
pnpm exec prisma generate
pnpm exec prisma migrate deploy   # creates the schema, or applies new migrations
pnpm dev                          # builds packages/policy and packages/connectors, then http://localhost:3000
```

`pnpm dev` builds the workspace packages the gateway imports first, because they resolve to their `dist/` folders, which a fresh clone does not have. To run the compiled gateway instead, run `pnpm build` from the repository root, then `pnpm start` here (it runs `dist/server.js` with `tsx`, like the Docker image). `tsx` is a dev dependency of the gateway, so keep dev dependencies installed (no `pnpm install --prod`) or install `tsx` globally, as the image does.

`prisma migrate deploy` applies the migrations in `prisma/migrations/`, starting with the `0_init` baseline on an empty database. Run it again after you pull changes that add migrations. Do not use `prisma db push`: it skips the hand-written SQL in the migrations (such as the partial unique index on enabled policy versions) and records no migration history.

##### Databases created before the baseline migration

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

Check that it is up (in Windows PowerShell 5.1, type `curl.exe`: plain `curl` there is another command):

```bash
curl http://localhost:3000/health
```

#### 3. Run the web UI

In a second terminal, from the repository root:

```bash
cd web-ui
pnpm dev             # http://localhost:5173
```

Open `http://localhost:5173/dashboard`, sign up, and create an agent. The web UI expects the gateway at `http://localhost:3000`; set `VITE_API_URL` (see `web-ui/.env.example`) to point it elsewhere.

### Run with Docker

The [Quickstart](#quickstart) runs the Docker stack. In it, the gateway is at `http://localhost:3000` and the web UI at `http://localhost:5173`. The web UI's nginx also proxies the gateway on its own origin (`/v1`, `/mcp` and the OAuth endpoints), and the web bundle calls the API there (`VITE_API_URL=/`), so one origin serves everything; that is what the [tunnel](#connect-claude-or-chatgpt-through-a-tunnel) exposes. Without the demo workspace, open `http://localhost:5173/dashboard` and sign up to create your first tenant. Root admin calls use `GATEPOINT_ROOT_ADMIN_TOKEN` from `.env`. `OPENAI_API_KEY` defaults to a placeholder, so dashboard summaries fail; to use them, type `GATEPOINT_OPENAI_API_KEY=<key>` into `.env` yourself (`env.mjs --set` refuses secrets, so they stay out of shell history) and run `docker compose up -d gateway`.

Compose reads the root `.env` that `env.mjs` writes; `node scripts/setup/env.mjs --check` lists which settings are set without showing them. Without a `.env`, `docker-compose.yml` falls back to dev-only placeholder credentials. Never use those if the stack is reachable by anyone else, or in production. On startup the gateway runs `prisma migrate deploy` (see step 2), which creates the schema on a new volume and applies new migrations after you pull. Older images created the schema with `db push`, so if the gateway exits at startup with error P3005, either run `docker compose down -v` (this deletes the database volume) and start again, or mark the existing migrations as applied as described in [Databases created before the baseline migration](#databases-created-before-the-baseline-migration).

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

In Windows PowerShell 5.1, type `curl.exe` instead of `curl` (there `curl` is another command).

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

A new workspace starts with a default rule per risk tier for every agent: reading is allowed, drafting and forwarding ask you first, and destructive actions are blocked. Change them on the **Permissions** page of the web UI (the permission grid; `PUT /v1/dashboard/rules/:agentKey/:actionId`). Policies written as JSON before the grid existed keep applying and show there as read-only custom cells, which an admin can remove.

### Connect Claude or ChatGPT through a tunnel

`docker-compose.yml` has an optional [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) under the `tunnel` profile: a random `https://<name>.trycloudflare.com` URL, no Cloudflare account needed, in front of the web UI's origin (which proxies the gateway). That one URL serves `/mcp`, the OAuth endpoints and the consent screen.

The tunnel makes your stack reachable by anyone who has the URL, and the default secrets in `docker-compose.yml` are public. Make sure `.env` holds your own: the Quickstart's `env.mjs` generated them, and running it again only fills what is missing (the web proxy also refuses the `X-Root-Admin-Token` header, so the root token only works on `localhost:3000`). Also [limit who can sign up](#limit-who-can-sign-up).

```bash
node scripts/setup/env.mjs
```

1. Start the stack with the tunnel:

   ```bash
   docker compose --profile tunnel up -d --build
   ```

2. Read the tunnel URL from its log:

   ```bash
   docker compose logs tunnel | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | head -n 1
   ```

   In Windows PowerShell:

   ```powershell
   (docker compose logs tunnel | Select-String 'https://[a-z0-9-]+\.trycloudflare\.com').Matches.Value | Select-Object -First 1
   ```

3. Point the gateway at it, and recreate only the gateway (the tunnel keeps its URL):

   ```bash
   node scripts/setup/env.mjs --set GATEPOINT_PUBLIC_BASE_URL=https://<name>.trycloudflare.com --set GATEPOINT_WEB_APP_URL=https://<name>.trycloudflare.com
   docker compose --profile tunnel up -d gateway
   ```

4. Add `https://<name>.trycloudflare.com/mcp` to a client, then sign in and click **Allow** on the consent screen:
   - **claude.ai** or the desktop app: **Customize → Connectors**, **+ → Add custom connector**, paste the URL, **Add**, then **Connect**. Any plan (Free allows one custom connector); on Team and Enterprise an organization owner adds it first.
   - **ChatGPT** (chatgpt.com, a Business, Enterprise or Edu workspace that allows MCP plugins): **Plugins → + → Add custom MCP server**, paste the URL, choose OAuth, create it, then install it.
   - **Claude Code**: `claude mcp add --transport http gatepoint https://<name>.trycloudflare.com/mcp`, then `/mcp` → **Authenticate**.

What the gateway needs behind the tunnel, all set in `docker-compose.yml`:

- `PUBLIC_BASE_URL` is the tunnel URL: it is the OAuth issuer, and every access token is bound to `<PUBLIC_BASE_URL>/mcp`. A quick tunnel gets a new URL each time the `tunnel` container restarts; repeat steps 2 and 3, and clients sign in again (their old tokens name the old URL).
- `WEB_APP_URL` is the tunnel URL too: `/authorize` sends the browser to `<WEB_APP_URL>/connect/consent`.
- `TRUST_PROXY=loopback, linklocal, uniquelocal` trusts `X-Forwarded-*` from nginx and cloudflared on the compose network only. Per-IP rate limits then see the real client, and requests that reached the tunnel over HTTPS count as secure, so their session cookies are `Secure` while plain-HTTP `localhost` keeps working (`COOKIE_SECURE` stays `false`).
- CORS needs no change: the browser only talks to the tunnel origin (the web bundle calls the API on its own origin, `VITE_API_URL=/`). If you serve the web UI from a different origin than the API, add it to `CORS_ORIGINS`.
- Real Gmail: set `GATEPOINT_GOOGLE_CLIENT_ID`/`GATEPOINT_GOOGLE_CLIENT_SECRET`, set `GATEPOINT_GOOGLE_REDIRECT_URI=https://<name>.trycloudflare.com/v1/connections/google/callback`, and add that URI and `https://<name>.trycloudflare.com/v1/portal/google/callback` (Sign in with Google, on the same host) to the Google client (a new tunnel URL needs new entries). `GATEPOINT_CONNECTOR_MODE=fake` swaps Gmail's API for a demo mailbox, but **Connect Gmail** still signs in with Google, so it needs the Google client as well; without one the consent screen says Gmail can't be connected on this server.

For a permanent HTTPS URL on your own server (Caddy, automatic certificates, backups), see [`docs/deploy.md`](docs/deploy.md).

To show Gatepoint to someone without any setup on their side (one invitation link, their own Claude or ChatGPT, a simulated inbox), run the invitation-only hosted demo: [`docs/demo.md`](docs/demo.md).

### Limit who can sign up

Anyone who can open the web UI can create an account and a workspace, with email and password or with **Continue with Google** (including from the MCP consent screen). Before you expose the stack through a tunnel or a public deployment, list who may sign up:

```bash
node scripts/setup/env.mjs --set "GATEPOINT_SIGNUP_ALLOWED_EMAILS=priya@acme.com, omar@example.org, @acme.com"
docker compose up -d gateway
```

Each entry is an exact address or a whole domain (`@acme.com`, which does not include subdomains), matched case-insensitively; outside compose the gateway variable is `SIGNUP_ALLOWED_EMAILS`. Anyone else is refused with `signup_not_allowed` ("This Gatepoint only accepts invited emails"), the same answer whether or not an account with that email exists, and the attempt is recorded as `signup.refused` in the audit log. A malformed entry stops the gateway at startup. Empty or unset means open sign-up, the default for local development.

The list only gates creating accounts. People who already have an account keep signing in after you take them off the list; removing someone is a separate admin action. The root-admin `POST /v1/tenants` route, which only an operator holding `ROOT_ADMIN_TOKEN` can call, is not affected.

## How it works

### Agents

Agents call tools through the MCP server at `/mcp`, and the gateway runs each call itself (see "Connector actions"). An MCP client signs in with OAuth 2.1 when the user pastes the `/mcp` URL, or sends an agent grant token (`gp_agt_...`, see "Credentials") as a bearer token.

### Policies, approvals and audit

Policies are deterministic JSON documents evaluated on both the request and the response of a tool call. They can `deny` a call, `require_approval` (the call waits until a human approves or denies it in the dashboard), or `redact` fields in the response using JSONPath. Only humans create, edit, enable or disable policies, from the dashboard. Calls, decisions and admin actions are written to an audit log.

### Connector actions

For connector actions (`gmail.search_messages`, `gmail.get_message`, `gmail.create_draft`, `gmail.forward`) the gateway runs the upstream call itself (`gateway/src/pipeline/executeAction.ts`, called by the MCP server's `tools/call`). It validates the agent's arguments with the action's schema, picks the user's active Gmail connection with the needed scopes, and computes policy facts such as `$.derived.external_recipients` from the arguments and the tenant's `verifiedDomains`: agents cannot supply facts. With no policy for the tenant, agent and action, the call is denied. A `deny` or `require_approval` decision records the call (`DENIED` or `APPROVAL_PENDING` with a pending approval) without running it. An allowed call runs, response rules redact or withhold the result, and the outcome is recorded on the `ToolCall` and in the audit log.

Each gateway instance also runs an approval sweeper (`gateway/src/approvals/sweeper.ts`, every `APPROVAL_SWEEP_INTERVAL_MS`). An approval nobody decided within `APPROVAL_EXPIRY_MS` is denied as expired, its call never runs, and the agent gets `status: "expired"`. A call still running `TOOL_CALL_STUCK_AFTER_MS` after it started (its gateway most likely stopped mid-call) becomes `OUTCOME_UNKNOWN` and is never retried, because a sent email cannot be unsent; the agent gets `status: "outcome_unknown"`. Each change is a status-guarded update logged once, however many instances sweep.

### Credentials

- **Root admin token** (`ROOT_ADMIN_TOKEN`): server-side admin credential, used to create tenants. Never ship it to agents or browsers.
- **Credential vault**: OAuth refresh tokens the gateway holds for a tenant are stored encrypted (AES-256-GCM with a per-record key, wrapped by `VAULT_KEK_V1`) and bound to their tenant and owner, so a row copied elsewhere does not decrypt. Keep the key out of the database and its backups; losing it makes stored credentials unreadable.
- **User connections**: when a user connects Gmail, only the refresh token is kept, in the vault, under the `Connection` row it belongs to. Access tokens are fetched from Google when the gateway needs one, cached in memory for at most 50 minutes, and never stored or logged. The OAuth flow uses PKCE and a one-time `state` bound to the signed-in user, valid for 10 minutes.
- **Google sign-in**: nothing from Google is stored but the account's `sub` (`PortalUser.googleSub`); the access token from the sign-in exchange is dropped unread. The attempt's `state` is stored hashed, works once, expires after 10 minutes and must match a cookie set on the browser that started it.
- **Agent grants** (`gp_agt_...`): the MCP bearer token for one agent acting for one user. Shown once, stored as a sha256 hash, compared in constant time, revocable from the dashboard. It stops working when it is revoked, its agent is deleted or its user leaves the tenant.
- **Personal access tokens**: short-lived tokens (one hour by default, at most 24) issued from **Settings** for scripts and development CLIs that call the dashboard API. A token acts with its user's role, is shown once and is stored bcrypt-hashed.

## Design decisions

### The gateway holds the credentials and runs the action

```text
agent (Claude, ChatGPT, a script)
  │  MCP tools/call, with a grant token or an OAuth token bound to <PUBLIC_BASE_URL>/mcp
  ▼
gateway ── validate args ── derive facts ── policy: allow | ask | block
  │                                              │ ask: hold the request, wait for a person
  ▼                                              ▼
Gmail API  ◀── access token fetched for the call, from the vaulted refresh token
```

The agent never sees a Google credential, so it cannot call Gmail around the gateway. The facts rules match on, such as `derived.external_recipients`, are computed from the arguments and the workspace's verified domains, never taken from the agent. Refresh tokens are sealed with AES-256-GCM under a per-record key, wrapped by `VAULT_KEK_V1` and bound to their tenant and owner (see [Credentials](#credentials)).

### Fail closed

A call runs only when a policy allows it. No policy for the agent and action, an invalid policy, regex or JSONPath, or a full approval queue (`APPROVAL_CAP_PER_AGENT`, `APPROVAL_CAP_PER_TENANT`) all deny. An approval covers exactly the arguments the reviewer saw: their hash (`argsHash`, sha256 of RFC 8785 JSON) is stored with it, and if the stored arguments no longer match at run time the call fails with `args_mismatch` without reaching Gmail.

### At most once: the APPROVED → EXECUTING claim

```mermaid
stateDiagram-v2
  [*] --> APPROVAL_PENDING: Ask rule
  APPROVAL_PENDING --> APPROVED: reviewer approves
  APPROVAL_PENDING --> DENIED: reviewer denies, or nobody decides in time
  APPROVED --> EXECUTING: claim, UPDATE ... WHERE status = 'APPROVED'
  EXECUTING --> SUCCEEDED
  EXECUTING --> FAILED: did not complete
  EXECUTING --> OUTCOME_UNKNOWN: sweeper, after TOOL_CALL_STUCK_AFTER_MS
```

Sending email is not idempotent, and several requests can race to run one approved call: the held `tools/call`, `gatepoint_await_approval`, another gateway instance. Each one tries the claim, a compare-and-set in Postgres, and exactly one gets the row. The others wait for the outcome it records. A waiter whose hold runs out while the call is running answers `approved_running` ("it may already have happened; do not call it again"), never "not run".

### Uncertain delivery is reported, not retried

If a gateway stops between the claim and recording the result, the row stays `EXECUTING`. The sweeper (every `APPROVAL_SWEEP_INTERVAL_MS`, default 30 s) marks it `OUTCOME_UNKNOWN` once it has been running for `TOOL_CALL_STUCK_AFTER_MS` (default 10 minutes). It is never retried: retrying could send the email twice. The agent gets `status: "outcome_unknown"`, telling it not to retry and to ask the user to check the Sent folder. A Gmail call that times out is different: it ends `FAILED` with code `upstream_timeout`, and the agent gets `status: "failed"` with a note that it may or may not have happened and should be checked before trying again. The demo guide and the example agent count it as outcome unknown. Every other `FAILED` call did not reach Gmail, or Gmail refused it, so nothing was sent.

### A tamper-evident log with signed checkpoints

Policy decisions, approval requests and decisions, rule changes, Gmail connections added or revoked, and each call's outcome (executed, or outcome unknown) are appended to a per-tenant hash chain, the decision log. Other admin actions, such as creating agents or grants, go to the ordinary audit log, which is not chained. An entry for something that already happened (a sent email, a revoked token) is written best-effort: if appending fails after three tries, the gateway logs an error and the chain misses that entry.

```text
hash[n] = sha256( hash[n-1] || JCS({ seq, at, kind, payload, prevHash }) )
```

A database trigger rejects `UPDATE`, `DELETE` and `TRUNCATE`, and `GET /v1/dashboard/audit/verify` recomputes the chain. Someone who owns the table could still rewrite it and recompute every hash, so the gateway also signs checkpoints: an Ed25519 signature (`GW_CA_ED25519_PRIVATE_B64`) over the tenant, a `seq` and its hash, exported from the dashboard (`/v1/dashboard/audit/checkpoint`) and kept outside the database. A rewrite at or before a kept checkpoint no longer verifies. Entries after the newest kept checkpoint are covered only by a later one. Checkpoints need the signing key: without `GW_CA_ED25519_PRIVATE_B64` the checkpoint routes answer `503 checkpoints_not_configured`. The compose files do not pass it to the gateway yet, so today checkpoints work when you run the gateway from source with the key in `gateway/.env` (32 random bytes, base64: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`). Keep that key away from the database: whoever holds it can sign a checkpoint for a rewritten chain. Payloads hold ids, hashes and derived facts, never email bodies or addresses.

### Supported today

- Gmail through MCP: search, read, draft and forward, against real Gmail or a fake in-memory mailbox (`CONNECTOR_MODE=fake`).
- MCP over streamable HTTP, with OAuth 2.1 (Claude, ChatGPT, Claude Code) or agent grant tokens.
- A permission grid per agent and action (allow, ask, block, with conditions), approvals in the web UI, and held calls that return the result once someone decides.
- The decision log, per-agent rate limits, the approval cap and an invitation-only hosted demo. Signed checkpoints too, once `GW_CA_ED25519_PRIVATE_B64` is set (not yet in the Docker stack).

### Current limitations

- Gmail is the only connector.
- The Docker stack does not configure the checkpoint signing key, so checkpoints answer 503 there.
- Slack can be installed and given a channel, but approval cards are not posted yet.
- The fake mailbox lives in memory: a gateway restart empties its outbox, while the call records stay.
- A call marked `OUTCOME_UNKNOWN` needs a person to check what happened; Gatepoint cannot.
- When a response rule withholds a result, the action has already run, but the agent is told it was blocked.
- Approval webhooks fire when someone decides, not when the approved action finishes.

## Migrating from Conduit

One Conduit name that integrations may depend on changed:

| Before                                    | Now                     | Old name still works?                                               |
| ----------------------------------------- | ----------------------- | ------------------------------------------------------------------- |
| Webhook `User-Agent: Conduit-Gateway/1.0` | `Gatepoint-Gateway/1.0` | No. Verify webhooks with `X-Webhook-Signature`, not the user agent. |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks and PR conventions, and the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE).
