# Deploy Gatepoint on Fly.io

This runs Gatepoint on [Fly.io](https://fly.io) at `https://gatepoint.<your domain>`: always on, with a certificate Fly manages and a URL that never changes. The claude.ai connector and every provider's OAuth callback are registered once and keep working. A quick tunnel's URL changes on every restart and expires; this one doesn't.

It's the same shape as the [VPS deploy](deploy.md), with Fly in place of the server and Caddy. Read [What "dev-grade" means](deploy.md#what-dev-grade-means-for-a-pilot) there first: it applies here unchanged, except that Fly patches the hosts and restarts crashed machines for you.

Nothing here creates anything until you run it. Every `fly` command acts on your Fly account and can cost money.

## What you get

```
internet --443--> Fly edge (TLS, your certificate)
                    --> web app: nginx, the web UI  --Flycast, private-->  gateway app: API, /mcp, OAuth  -->  Postgres
                                                                                     /data volume
```

- **Two Fly apps**, from the two images the compose stack builds:
  - `web` ([deploy/fly/web/fly.toml](../deploy/fly/web/fly.toml)) is the only public app. Its nginx serves the web UI and proxies `/v1`, `/mcp`, `/.well-known/oauth-*`, `/authorize`, `/token`, `/register`, `/revoke` and the health endpoints to the gateway, so one origin serves everything. It refuses the `X-Root-Admin-Token` header, as in compose.
  - `gateway` ([deploy/fly/gateway/fly.toml](../deploy/fly/gateway/fly.toml)) has **no public address**. The web app reaches it at `<gateway app>.flycast:3000` over Fly's private network. Its service is raw TCP, so Fly's proxy passes nginx's `Host` and `X-Forwarded-*` headers through untouched.
- **The nginx upstream is the only difference from compose.** `web-ui/nginx.conf.template` reads it from `GATEPOINT_GATEWAY_UPSTREAM`. The image defaults it to `gateway:3000` (the compose service), and the Fly web app sets it to the gateway's Flycast name.
- **The gateway is always on.** `auto_stop_machines = false` and `min_machines_running = 1`, because:
  - a call held for approval waits up to 45 s inside one request;
  - the approval and OAuth sweepers run on timers;
  - one Postgres `LISTEN` connection wakes held calls when someone decides.

  Fly's proxy only counts incoming connections, so with auto-stop it would stop a gateway in the middle of that work.

- **Migrations run once per deploy**, as the gateway's `release_command` (`prisma migrate deploy`), before any machine is updated. A failed migration stops the deploy, and the old gateway keeps serving.
- **Health checks.** The gateway's is `/readyz`, which also checks the database. The web app's is a static file.
- **A volume at `/data`** on the gateway, for `secrets.json`. With the three bootstrap secrets set through `fly secrets set` (step 4, recommended), the gateway never writes to it.

**Cost.** This is two always-on `shared-cpu-1x` machines (1 GB for the gateway, 256 MB for the web app), a 1 GB volume, and the database. Check [fly.io/pricing](https://fly.io/pricing) for current prices before you start; this guide doesn't quote them.

## What you need

- A Fly.io account with a payment method, and [`flyctl`](https://fly.io/docs/flyctl/install/), signed in (`fly auth login`).
- A domain whose DNS you control.
- A clone of this repository at a release tag or a commit you've checked ([VPS step 3](deploy.md#3-get-the-code-pinned)). Run every `fly deploy` from its root: the builds need the pnpm workspace.
- `openssl`, to generate secrets (any machine).

## 1. Choose names and edit the two fly.toml files

The two files in this repository hold the values gatepoint.dev itself runs with (apps `gatepoint-prod-gateway` and `gatepoint-prod`). For now its public origin is the web app's `https://gatepoint-prod.fly.dev` rather than `https://gatepoint.dev`, because some networks, a university's among them, block the newly registered domain. Moving to the custom domain later is the same five-value edit described below. Fly app names are global, so for your own deployment choose your own names, then edit:

- **`deploy/fly/gateway/fly.toml`:**
  - `app`;
  - `primary_region` (`fly platform regions` lists them; pick one near your users and your database);
  - every `https://gatepoint-prod.fly.dev`, which becomes `https://gatepoint.<your domain>` (or your own app's `fly.dev` address): in `PUBLIC_BASE_URL`, `WEB_APP_URL`, `CORS_ORIGINS`, `GOOGLE_REDIRECT_URI` and `GOOGLE_SIGNIN_REDIRECT_URI`.
- **`deploy/fly/web/fly.toml`:**
  - `app`;
  - `primary_region` (the same region);
  - `GATEPOINT_GATEWAY_UPSTREAM`, set to `<your gateway app>.flycast:3000`.

`pnpm test:repo` checks that the two files still agree with each other. The `app` values must equal the names you create in step 2. The rest of this guide uses the placeholders `gatepoint-gateway`, `gatepoint-web`, `iad` and `gatepoint.example.com`; substitute your own names and domain.

## 2. Create the apps

```bash
fly apps create gatepoint-gateway
fly apps create gatepoint-web
```

## 3. Postgres

The gateway needs two connection strings:

- `DATABASE_URL`, used by Prisma for every query.
- `DATABASE_LISTEN_URL`, held open as one connection that runs `LISTEN`, so a reviewer's decision wakes the held call at once.

**`DATABASE_LISTEN_URL` must be a direct connection to Postgres, never a pooled one** (a session-mode pooler also works). Approvals use `LISTEN`/`NOTIFY`, and a transaction-mode pooler (PgBouncer `pool_mode = transaction`, Supabase's port 6543, Neon's `-pooler` host) hands each statement to whichever server connection is free. The `LISTEN` is accepted, the notifications never arrive, and nothing reports an error. Held calls then only notice a decision on their 10-second re-read, which is slower than having no listen URL at all (a 2-second poll).

For one gateway machine, the simplest choice is the same direct URL for both variables. Prisma's own pool is small.

Use one of these, in the region you chose:

- **Fly Managed Postgres.** Create a cluster with `fly mpg create` (or in the dashboard). From its connection details, take the **direct** connection string, not the pooled (PgBouncer) one, for both variables.
- **Fly Postgres (the unmanaged `fly postgres` app).** Run `fly postgres create`, then `fly postgres attach <postgres app> -a gatepoint-gateway`. The `attach` command sets `DATABASE_URL` to a direct `<postgres app>.flycast:5432` URL. Set `DATABASE_LISTEN_URL` to the same value. You run this one yourself: backups, upgrades and failover are yours.
- **Neon.** Use the connection string **without** `-pooler` in the host name for `DATABASE_LISTEN_URL`, and preferably for both. If the database scales to zero, the first request after it has been idle waits for it to wake. Pick a setting that keeps it awake if that matters to you.
- **Supabase.** Use the direct connection (`db.<project>.supabase.co:5432`; Fly machines have IPv6, which it needs) or the session pooler (port 5432 on `pooler.supabase.com`). **Never use the transaction pooler on port 6543** for `DATABASE_LISTEN_URL`.

An external database should require TLS: keep `sslmode=require` in the URL if the provider gives it.

## 4. Set the secrets, before the first deploy

The gateway's own three secrets can come from the environment or from `/data/secrets.json`, and **the environment wins** (that's how [bootstrap secrets](deploy.md#4-create-env) work). On Fly, set all three with `fly secrets set`:

- Fly keeps them encrypted, and they reach every machine, including the one that runs the release command.
- Nothing depends on the volume. If the volume were lost or recreated (a new region, a moved machine), a vault key that lived only in `secrets.json` would be gone, and **every stored credential with it**. The volume would then only ever hold names you didn't set.

Generate them on your machine and stage them, so nothing deploys yet. **Copy each value into a password manager as you go.** Fly secrets can't be read back from `flyctl`, and losing `VAULT_KEK_V1` makes every stored Google, GitHub and Slack credential unreadable. Keep that copy apart from database backups.

```bash
fly secrets set --stage -a gatepoint-gateway \
  ROOT_ADMIN_TOKEN="$(openssl rand -hex 32)" \
  VAULT_KEK_V1="$(openssl rand -base64 32)" \
  GW_CA_ED25519_PRIVATE_B64="$(openssl rand -base64 32)"
```

(To keep copies, generate each value into a shell variable first, save it, then pass the variable.)

Then the database, the sign-up allow-list, and the OpenAI key:

```bash
fly secrets set --stage -a gatepoint-gateway \
  DATABASE_URL='postgresql://...direct...' \
  DATABASE_LISTEN_URL='postgresql://...direct...' \
  SIGNUP_ALLOWED_EMAILS='you@example.com,@yourcompany.com' \
  OPENAI_API_KEY='sk-...'
```

- **`SIGNUP_ALLOWED_EMAILS` before the first deploy.** Until it's set, anyone who opens the URL can create a workspace, and **the first person to sign up becomes the instance owner**. It takes comma-separated addresses and `@domain` entries. Who may sign up, and how they prove they own their address, works exactly as in the [VPS guide](deploy.md#4-create-env).
- **`OPENAI_API_KEY`** is required at startup, but only dashboard summaries use it. If you don't want summaries, any placeholder will do.
- **Provider credentials** (Google, GitHub, Slack, Microsoft, ...) don't go here. Paste them into **Connections → Gateway setup** in the web UI after the deploy; they're stored encrypted with the vault key. Environment variables still work and win, as `fly secrets set GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=...`.

Then email, which Gatepoint sends through [Resend](https://resend.com): the link that confirms a new account's address, password reset links, and workspace invitations.

1. In Resend, add a sending domain, such as `mail.example.com`, and add the DNS records Resend shows for it at your DNS provider. These are an MX record and an SPF TXT record (`v=spf1 include:amazonses.com ~all`) on `send.mail.example.com`, and a DKIM TXT record at `resend._domainkey.mail.example.com`. If the parent domain has no DMARC record, add a TXT record at `_dmarc.example.com`: `v=DMARC1; p=none; rua=mailto:you@example.com`. Move it to `p=quarantine` once its reports show only your own mail. Wait until Resend says the domain is verified.
2. Create a Resend API key with **Sending access** for that domain only.
3. Stage it with the From address:

   ```bash
   fly secrets set --stage -a gatepoint-gateway \
     RESEND_API_KEY='re_...' \
     EMAIL_FROM='Gatepoint <noreply@mail.example.com>'
   ```

- **Set both or neither.** One alone stops the gateway at startup.
- **Without them**, the gateway logs each email (address and subject, never the link) instead of sending it. New accounts then sign in without confirming their address, nobody can reset a password, and admins copy invitation links themselves.
- **With them**, a new password account signs in only after opening the emailed link and entering its password there. Accounts that existed before email verification were marked confirmed by the migration, and Google sign-in doesn't need the link. An account created while the variables were unset is asked to confirm at its next password sign-in. Links in the emails point at `WEB_APP_URL`.
- A workspace sends at most 50 invitation emails a day. Past that, the admin copies the link.

`fly secrets list -a gatepoint-gateway` shows the names and digests, never the values.

## 5. Give the gateway a private address, and only that

```bash
fly ips allocate-v6 --private -a gatepoint-gateway
```

This is its Flycast address: `gatepoint-gateway.flycast` resolves to it from any app in your organization. It survives deploys and resolves even while the gateway restarts, so nginx can resolve it at start. Don't allocate a public IP for the gateway.

## 6. Create the gateway's volume

```bash
fly volumes create gatepoint_data --region iad --size 1 -a gatepoint-gateway
```

The name must match `source` under `[mounts]`. Fly mounts it at `/data` and gives the mount point to the image's `node` user. Fly snapshots volumes daily. With the three secrets set in step 4, `secrets.json` stays empty, and the volume only matters if you later remove one of them.

## 7. Deploy the gateway

```bash
fly deploy . --config deploy/fly/gateway/fly.toml --no-public-ips
```

The image builds on Fly's remote builder; the first build takes several minutes. Then `prisma migrate deploy` runs as the release command, and the machine starts. Check it:

```bash
fly ips list -a gatepoint-gateway     # one private v6 address, nothing public
fly status -a gatepoint-gateway       # one machine, started, checks passing
fly logs -a gatepoint-gateway
```

If `fly ips list` shows a public address, release it with `fly ips release <address> -a gatepoint-gateway`.

The log names any setting it rejects (a missing secret, an http URL). With all three secrets set, there is no "Generated ..." line about `secrets.json`. If one appears, a secret is missing: set it, and copy the generated value out first if anything was stored with it.

## 8. Deploy the web app

```bash
fly deploy . --config deploy/fly/web/fly.toml
```

Fly gives it public addresses and a `gatepoint-web.fly.dev` hostname. Check that the whole path works, from the edge through nginx to the gateway and the database:

```bash
curl -fsS https://gatepoint-web.fly.dev/readyz
```

It answers `{"status":"ready"}`. Don't sign up on the `fly.dev` address. The gateway's URLs all name your domain, so cookies and OAuth only work there.

## 9. Your domain

Add the certificate on the **web** app:

```bash
fly certs add gatepoint.example.com -a gatepoint-web
```

Then create the DNS record it asks for, at your DNS provider:

- **A subdomain** (`gatepoint.example.com`): a **CNAME** to `gatepoint-web.fly.dev`.
- **The apex** (`example.com`), or a provider that can't do CNAME there: an **A** record to the app's IPv4 and an **AAAA** record to its IPv6. Get both from `fly ips list -a gatepoint-web`.
- **On Cloudflare DNS**, set the record to **DNS only** (grey cloud), so Fly can complete the certificate check and terminate TLS itself.

Then wait for the certificate:

```bash
fly certs show gatepoint.example.com -a gatepoint-web
```

When it says the certificate is issued:

```bash
curl -fsS https://gatepoint.example.com/readyz
```

`PUBLIC_BASE_URL` and `WEB_APP_URL` in the gateway's fly.toml must be exactly `https://gatepoint.example.com` (step 1). If you change the domain later, edit them and deploy the gateway again.

## 10. Register the callback URLs

Open `https://gatepoint.example.com`, sign up as an allow-listed address (the first account owns the instance), and go to **Connections → Gateway setup**. Each provider's form shows the exact callback to register, with a copy button. For reference, they are:

| Provider                                      | Redirect / callback URL                                                                                                                   |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Google (Gmail, Calendar, Drive, Sheets)       | `https://gatepoint.example.com/v1/connections/google/callback`                                                                            |
| Google, **Sign in with Google** (same client) | `https://gatepoint.example.com/v1/portal/google/callback`                                                                                 |
| GitHub (GitHub App)                           | `https://gatepoint.example.com/v1/connections/github/callback`                                                                            |
| Slack (one app, both URLs)                    | `https://gatepoint.example.com/v1/connections/slack/callback` and `https://gatepoint.example.com/v1/dashboard/slack/callback` (approvals) |
| Microsoft (Outlook Mail, Outlook Calendar)    | `https://gatepoint.example.com/v1/connections/microsoft/callback`                                                                         |
| Notion                                        | `https://gatepoint.example.com/v1/connections/notion/callback`                                                                            |
| Linear                                        | `https://gatepoint.example.com/v1/connections/linear/callback`                                                                            |
| Atlassian (Jira)                              | `https://gatepoint.example.com/v1/connections/atlassian/callback`                                                                         |
| Dropbox                                       | `https://gatepoint.example.com/v1/connections/dropbox/callback`                                                                           |
| HubSpot                                       | `https://gatepoint.example.com/v1/connections/hubspot/callback`                                                                           |

Register them character for character. Creating the Google client is described in [VPS step 5](deploy.md#5-create-the-google-oauth-client-for-your-domain), and each provider's app in [docs/connectors.md](connectors.md). Unlike a quick tunnel, these never change.

## 11. Add the connector

The MCP URL is:

```
https://gatepoint.example.com/mcp
```

- **claude.ai**: in a chat, **+** → **Plugins** → **Add or manage plugins**, then **Add** → **Add custom connector**, paste the URL, **Continue**, **Add**.
- **ChatGPT** and **Claude Code**: as in [VPS step 8](deploy.md#8-add-the-connector).

## Hardening checklist

Before you invite anyone:

- [ ] **`SIGNUP_ALLOWED_EMAILS` was set before the first deploy** (step 4). If the gateway ever ran without it, look at who signed up, and check who owns the instance.
- [ ] **`RESEND_API_KEY` and `EMAIL_FROM` are set** (step 4), and Resend shows the domain verified. The gateway logs `RESEND_API_KEY is not set` at startup when they aren't.
- [ ] **`TRUST_PROXY` is `loopback, linklocal, uniquelocal`** (fly.toml). Every hop in front of the gateway is on Fly's private ranges, so `req.ip` is the client that Fly's edge recorded, and per-IP rate limits work. If the audit log shows one `172.16.x.x` or `fdaa:` address for everyone, a hop isn't private as expected: set `TRUST_PROXY = "2"` (Fly's edge and nginx) and deploy again.
- [ ] **`COOKIE_SECURE = "true"`** (fly.toml), and `force_https = true` on the web app.
- [ ] **No public default secrets.**
  - `ROOT_ADMIN_TOKEN`, `VAULT_KEK_V1` and `GW_CA_ED25519_PRIVATE_B64` are your own random values, set as Fly secrets and saved in a password manager.
  - The database password came from your provider, not `change-me`.
  - Neither fly.toml holds a secret (`pnpm test:repo` checks that the known secret names aren't set there; anything else is up to you).
- [ ] **The gateway has no public IP** (`fly ips list -a gatepoint-gateway`). The root admin token then only works from inside Fly's network: nginx refuses the header. To use it:

  ```bash
  fly ssh console -a gatepoint-gateway
  ```

  then run `node -e` / `curl` against `http://localhost:3000` there. Or forward the port with `fly proxy 3000 -a gatepoint-gateway`.

- [ ] **`DATABASE_LISTEN_URL` is direct** (step 3).
- [ ] **Backups exist** (below), and the vault key is stored apart from them.

## Update

Check out the new tag, then deploy the gateway first and the web app second:

```bash
fly deploy . --config deploy/fly/gateway/fly.toml --no-public-ips
fly deploy . --config deploy/fly/web/fly.toml
```

The release command applies new migrations before the gateway machine is replaced. Migrations can't be undone: take a database backup first. To roll back the code, find the previous image with `fly releases --image -a gatepoint-gateway`, deploy it with `fly deploy . --config deploy/fly/gateway/fly.toml --image <image>`, and restore the backup from before the migration.

The volume ties the gateway to one machine in one region, so a deploy replaces it in place. Expect a few seconds when `/mcp` and the API don't answer.

## Back up

- **The database.** Use your provider's backups: managed Postgres, Neon and Supabase all keep point-in-time history. For unmanaged Fly Postgres, run `pg_dump` yourself, through `fly proxy 5432 -a <postgres app>`, on a schedule.
- **The keys.** The password-manager copy of the three secrets from step 4, at least `VAULT_KEK_V1`. A restored database only decrypts its credentials with the same vault key.
- **`/data/secrets.json`**, only if the gateway generated anything (its log says so). Copy it out with `fly ssh sftp get /data/secrets.json -a gatepoint-gateway`, or better, move each value into `fly secrets set` and let the file go unused.

## Troubleshooting

- **The web app crash-loops with `host not found in upstream`.** `GATEPOINT_GATEWAY_UPSTREAM` names an app with no Flycast address. Do step 5, check the name in the web fly.toml, and deploy the web app again.
- **`502` on `/v1` or `/mcp`, but the UI loads.** The gateway isn't running or isn't healthy: `fly status -a gatepoint-gateway`, `fly logs -a gatepoint-gateway`.
- **The release command fails.** `prisma migrate deploy` can't reach the database (check `DATABASE_URL` and the database's region and network), or a migration failed. Nothing was replaced, so the old gateway is still serving.
- **Approvals take about 10 s to reach a held call.** `DATABASE_LISTEN_URL` goes through a transaction-mode pooler. Use a direct URL (step 3).
- **OAuth says `redirect_uri_mismatch`.** The URL registered at the provider differs from step 10, often `http` instead of `https`, or the `fly.dev` host instead of your domain.

## Staging

A second, separate copy for trying a branch before you merge it: **https://gatepoint-staging.fly.dev**. In GitHub, open **Actions → Deploy staging → Run workflow**, pick the branch, and run it. When the run finishes, its summary has the link.

**There is one staging slot. Each run replaces whatever branch was on staging,** and its migrations stay in the staging database. A branch with a migration that `main` doesn't have can leave the database ahead of the next branch you deploy. If that breaks a later deploy, reset the database (below).

It's the production setup with these differences:

- **Its own apps:** `gatepoint-staging` (web, [deploy/fly/staging-web/fly.toml](../deploy/fly/staging-web/fly.toml)) and `gatepoint-staging-gateway` (private, [deploy/fly/staging-gateway/fly.toml](../deploy/fly/staging-gateway/fly.toml)). `pnpm test:repo` fails if they drift from the production files in anything else.
- **Its own database and secrets.** Nothing is shared with production.
- **The web app stops when idle** and starts on the next request, in about a second. The gateway stays on, as in production: a stopped one would need about 20 s to start (its `prisma migrate deploy` waits for the paused database), longer than Fly's proxy waits. It runs with 512 MB, half of production's.
- **No volume**: all three bootstrap secrets are Fly secrets.
- **A password in front of the site.** The browser asks for user `staging` and the web app's `GATEPOINT_SITE_PASSWORD` before it shows the web UI or lets it call `/v1`. Behind it, sign-up is open: create an account with any email and password. The endpoints MCP clients and health checks call (`/mcp`, the OAuth endpoints, `/readyz`, `/llms.txt`) skip the password; they have their own auth, or nothing to protect. Production sets no password, so it has no gate.
- **The `fly.dev` address**, with no custom domain. Cookies and OAuth work there because the staging gateway's URLs name it. Google sign-in and provider connections need their own OAuth clients registered with `https://gatepoint-staging.fly.dev/...` callbacks.

### One-time setup

1. **The apps, and the gateway's private address:**

   ```bash
   fly apps create gatepoint-staging-gateway
   fly apps create gatepoint-staging
   fly ips allocate-v6 --private -a gatepoint-staging-gateway
   ```

2. **The database: a Fly Managed Postgres cluster on the Developer plan**, the smallest. It pauses while nothing is connected, so `?connect_timeout=60` gives it time to wake.

   ```bash
   fly mpg create --name gatepoint-staging-db --region iad --plan dev-256
   ```

   Take the **direct** connection string from `fly mpg status <cluster id>` and append `?connect_timeout=60`. Use it for both database variables in the next step.

   A second database in the production cluster would cost nothing more, but it would share production's server and memory, and an unmerged branch's migrations would run there. A self-run Postgres machine would cost less, but it needs its own config, and its backups would be yours.

3. **The secrets.** Generate new ones; never copy production's.

   ```bash
   fly secrets set --stage -a gatepoint-staging-gateway \
     ROOT_ADMIN_TOKEN="$(openssl rand -hex 32)" \
     VAULT_KEK_V1="$(openssl rand -base64 32)" \
     GW_CA_ED25519_PRIVATE_B64="$(openssl rand -base64 32)" \
     DATABASE_URL='postgresql://...direct...?connect_timeout=60' \
     DATABASE_LISTEN_URL='postgresql://...direct...?connect_timeout=60' \
     OPENAI_API_KEY='placeholder'
   fly secrets set --stage -a gatepoint-staging GATEPOINT_SITE_PASSWORD='<the site password>'
   ```

   There is no `RESEND_API_KEY` either, so staging logs emails instead of sending them, and new accounts sign in without confirming their address. To try the real emails there, stage `RESEND_API_KEY` (a separate key from production's) and `EMAIL_FROM` the same way.

   There is no `SIGNUP_ALLOWED_EMAILS`: the site password keeps strangers out, so anyone who has it can sign up without an invitation. The first account owns the staging instance. The password may not contain spaces or `:`. A short one is easy to guess by trying; it guards a test copy, not real data.

4. **Two deploy tokens, one per app.** Each can deploy only its own app, never production's.

   ```bash
   fly tokens create deploy -a gatepoint-staging-gateway -x 8760h
   fly tokens create deploy -a gatepoint-staging -x 8760h
   ```

   Add them as repository secrets `FLY_STAGING_GATEWAY_TOKEN` and `FLY_STAGING_WEB_TOKEN` (**Settings → Secrets and variables → Actions**, or `gh secret set FLY_STAGING_GATEWAY_TOKEN`). They expire after a year. Anyone who can push a branch can run the workflow, and a workflow file on that branch can read both tokens. That only reaches the staging apps, but give write access accordingly.

### Run it

**Actions → Deploy staging → Run workflow**. Leave **Use workflow from** on `main`, type the branch to deploy in **Branch to deploy**, and click **Run workflow**. It deploys the gateway (the release command migrates the staging database), then the web app, then waits for `https://gatepoint-staging.fly.dev/readyz`.

- **Any branch works**, including one cut before staging existed. The run builds the branch's code with `main`'s deploy files: the staging fly.toml files, `web-ui/Dockerfile`, `web-ui/nginx.conf.template`, the password script, and `web-ui/public/llms.txt` when the branch has none. Leave the box empty to deploy the branch picked under **Use workflow from** (that branch must then contain this workflow).
- **A much older branch can still fail.** One from before 4 November 2026 (the pnpm workspace and Docker setup) can't be built, and the run says so. Otherwise, its migrations run against a staging database that newer branches may have migrated further, and its code may not build with `main`'s web Dockerfile. Merge `main` into it, or [reset the database](#reset-the-database).
- **Only one run happens at a time.** A second run waits for the first, but GitHub keeps only one waiting run: starting a third cancels the one that was waiting.

By hand, from the repository root:

```bash
fly deploy . --config deploy/fly/staging-gateway/fly.toml --no-public-ips --ha=false
fly deploy . --config deploy/fly/staging-web/fly.toml --ha=false
```

### Reset the database

To start staging from an empty database (after a branch's migration, or to test sign-up as the first user again), drop and recreate it, then run the workflow:

```bash
fly mpg proxy <cluster id>   # in a second terminal, then connect with psql through localhost
```

`DROP SCHEMA public CASCADE; CREATE SCHEMA public;` empties it. The next deploy's release command rebuilds every table.
