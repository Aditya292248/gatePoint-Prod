# Deploy Gatepoint at a stable HTTPS URL

This puts Gatepoint on one small always-on server at `https://gatepoint.<your domain>`, so Google OAuth redirect URIs and the connectors in claude.ai, ChatGPT and Claude Code are set up once and keep working. It is meant for a pilot of about ten people. The quick tunnel in the README changes its URL on every restart; this does not.

Read [What "dev-grade" means](#what-dev-grade-means-for-a-pilot) before you invite anyone.

Want to show Gatepoint to people with one link and a simulated inbox instead of real Gmail? That is the hosted demo, a separate deployment on its own server: [docs/demo.md](demo.md).

### A VPS with Caddy, or Fly.io?

Both give you one stable `https://gatepoint.<your domain>` origin, with the same images and the same nginx in front of the gateway.

- **This guide: a VPS with Caddy.**
  - You get one server and one bill, with Postgres in a container next to the gateway.
  - Backups, OS updates and firewall rules are yours.
  - You need a public IP with ports 80 and 443 open, or the Cloudflare tunnel described below.
- **[docs/deploy-fly.md](deploy-fly.md): Fly.io.**
  - No server to patch, and no ports to open. Fly's edge holds the certificate, and the gateway has only a private address.
  - It's two apps (web and gateway, which stays always on) plus a database you pick: Fly Postgres, Neon or Supabase.
  - The bootstrap secrets go in `fly secrets`, not in a volume.
  - You pay for two always-on machines and the database, and `fly deploy` replaces `docker compose up`.

## What you get

```
internet --443--> Caddy (certificates) --> web (nginx) --> gateway --> postgres
```

- **Caddy** gets and renews the certificate for your domain by itself and is the only thing that listens on the server's public ports (80 and 443). Postgres, the gateway and the web container are only reachable inside Docker's network: the override drops the dev file's published ports (which are bound to `127.0.0.1` there), and CI fails if anything but Caddy publishes a port.
- **nginx** (the existing `web` container) serves the web UI and proxies `/v1`, `/mcp` and the OAuth endpoints to the gateway on the same origin, and refuses the `X-Root-Admin-Token` header, so the root admin token only works from inside the server.
- `docker-compose.prod.yml` is an override on top of `docker-compose.yml`. It forces production values (real Gmail connectors, no fake sign-in, Secure cookies, every public URL derived from your domain), requires a real database password, and restarts everything unless you stop it.
- **The gateway's own secrets** (root admin token, credential vault key, the CA key that signs audit checkpoints) need no `.env` line: any that `.env` doesn't set, the gateway generates on its first start into `/data/secrets.json` (mode 600) in the `gateway-data` volume, and reads back on every later start. A value in `.env` always wins over the file.

## What you need

- A domain you control, and a DNS record you can add.
- A Linux server with a public IPv4 address: 2 vCPU and 2 GB of RAM or more (building the images needs the memory; add swap on a 1 GB machine), 20 GB of disk.
- Ports 80 and 443 (TCP, and UDP 443 for HTTP/3) reachable from the internet. Port 80 must stay open: Let's Encrypt validates over it.
- Docker Engine with **Docker Compose 2.24.4 or newer** (`docker compose version`). The override uses `!reset` to drop the base file's published ports; older Compose versions reject it.
- Node.js 20 or newer for the setup script, or use the Docker one-liner in step 4.
- A Google account that can create a Google Cloud project (step 5).

No cloud provisioning is included. If you can't open ports (a laptop, a home network), use the [Cloudflare named tunnel](#no-open-ports-a-cloudflare-named-tunnel) instead of Caddy.

## 1. Point the domain at the server

Add an **A record**: `gatepoint.example.com` to the server's IPv4 address. Add an AAAA record only if the server really answers on that IPv6 address; a wrong AAAA record makes certificate issuance fail. Check it from your machine:

```bash
dig +short gatepoint.example.com
```

It must print the server's IP before you start the stack.

## 2. Prepare the server

Install Docker Engine from [docs.docker.com/engine/install](https://docs.docker.com/engine/install/), and let a normal user run it (`sudo usermod -aG docker $USER`, then log in again). Open ports 22, 80 and 443 in the provider's firewall. Docker publishes container ports around `ufw`, so the provider's firewall is the one that counts; the stack publishes nothing but 80 and 443 either way.

## 3. Get the code, pinned

```bash
git clone https://github.com/Aditya292248/gatePoint-Prod.git gatepoint
cd gatepoint
git tag --sort=-v:refname
```

Check out the newest release tag, for example `git checkout v0.2.0`. If there are no tags, check out a commit you have looked at (`git checkout <commit>`) and write it down. Don't deploy a moving branch: you want to know what is running and be able to go back to it.

## 4. Create `.env`

```bash
node scripts/setup/env.mjs --prod --domain gatepoint.example.com
```

No Node.js on the server? Run the same script in a container, as your own user so the file is yours:

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/app -w /app node:24-alpine \
  node scripts/setup/env.mjs --prod --domain gatepoint.example.com
```

The script generates the root admin token, the credential vault key (`GATEPOINT_VAULT_KEK_V1`) and the Postgres password on the server and writes them to `.env` without printing them (mode 600). It sets `GATEPOINT_DOMAIN`, derives every URL from it, forces real connectors and no fake sign-in, and prints the two Google redirect URIs for step 5. It refuses an IP address, a URL, a port, a name that can't be public, `GATEPOINT_GOOGLE_SIGNIN_FAKE=true` and `GATEPOINT_CONNECTOR_MODE=fake`, and writes nothing when it refuses. Running it again keeps existing values.

Where the gateway's secrets live: **values in `.env` win.** Anything `.env` doesn't set, the gateway generates on its first start into `/data/secrets.json` in the `gateway-data` volume: with this script that is the CA key that signs audit checkpoints, and on a setup without these `.env` lines also the root admin token and the vault key. Back up both `.env` and that file ([Back up](#back-up)): losing the vault key, wherever it lives, makes every stored credential unreadable. Once the vault key is in `.env`, keep it there: removed, the gateway generates a new one into `secrets.json` and then refuses to start, because the credentials already stored don't open with it.

| Secret                           | Production (`env.mjs --prod`)                       | Local dev (`docker compose up`, no `.env`)          | If it is lost                                                                                |
| -------------------------------- | --------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Credential vault key             | `GATEPOINT_VAULT_KEK_V1` in `.env`                  | `VAULT_KEK_V1` in `/data/secrets.json`              | Every stored Google, GitHub and Slack credential is unreadable: users reconnect. Back it up. |
| Root admin token                 | `GATEPOINT_ROOT_ADMIN_TOKEN` in `.env`              | `ROOT_ADMIN_TOKEN` in `/data/secrets.json`          | Set a new one; nothing stored depends on it.                                                 |
| CA key (signs audit checkpoints) | `GW_CA_ED25519_PRIVATE_B64` in `/data/secrets.json` | `GW_CA_ED25519_PRIVATE_B64` in `/data/secrets.json` | New checkpoints are signed with a new key. Back it up.                                       |
| Postgres password                | `GATEPOINT_POSTGRES_PASSWORD` in `.env`             | `change-me` in `docker-compose.yml`                 | Reset it in Postgres.                                                                        |

Back up `.env` and `/data/secrets.json` (in the `gateway-data` volume), together, and apart from the database dumps.

If an `.env` value and `secrets.json` both hold a secret, with different values, the gateway uses the `.env` one and logs a warning naming the variable (never the values).

Then set who may sign up. Until you do, **anyone who can open the URL can create a workspace**, and the script warns about it:

```bash
node scripts/setup/env.mjs --prod --set GATEPOINT_SIGNUP_ALLOWED_EMAILS=alice@example.com,bob@example.com,@yourcompany.com
```

The value is comma-separated emails and `@domain` entries.

Being on the list is not enough to get an account: the person also has to show they own the address, so nobody can sign up as a colleague by typing their email. Gatepoint sends no email, so there are two ways:

- **Continue with Google**, for a Gmail address or an account your domain manages in Google Workspace (Google's `hd` claim names that domain). Google runs those mailboxes, so nothing else is needed. This applies to `@domain` entries and exact addresses alike. Any other Google account needs an invitation: a personal Google account made with a work address stays "verified" after that person leaves and loses the mailbox. Those get `invitation_required`. A Google account whose email Google never verified gets `email_not_verified`.
- **Email and password**, only with an invitation link you create for that one address and send to it yourself. Once the stack is running (step 6):

  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml exec gateway tsx dist/cli/signupInvite.js create alice@example.com --label "Alice, support"
  ```

  It prints a `https://gatepoint.example.com/dashboard#signup_invite=...&email=...` link once (only a hash is stored).
  - The link opens the sign-up form with the address filled in. It works once, for that address, for 7 days (`--days N`, up to 90).
  - `signupInvite.js list` shows each invitation's state. `signupInvite.js revoke <id>` voids an unused one.
  - The address must already be on the list. A Unicode domain may be typed either way (`bücher.de` or `xn--bcher-kva.de`).
  - Without a valid invitation, a listed address gets `invitation_required` or `invitation_invalid`. The refusal is recorded as `signup.refused` in the audit log, like an unlisted address. Creating and revoking invitations are audited too, with the OS user and host that ran the command.

**Upgrading a gateway that already had a list?** Before invitations, anyone could create a password account for a listed address they did not own. Such an account also locks the real owner out: their Google sign-in gets `account_conflict` and their invitation gets `user_exists`. List the password accounts that were created without an invitation and aren't linked to Google:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec gateway tsx dist/cli/signupInvite.js unproven
```

Check each one with its owner. Remove any account its owner didn't create, then send them an invitation. On a gateway that started with open sign-up, every password account is listed.

With the list empty, password sign-up needs no invitation (local development).

Check the file without printing any value:

```bash
node scripts/setup/env.mjs --prod --check
```

`Production check passed.` is what you want; warnings about the Google client are expected until step 5. **Now back up `GATEPOINT_VAULT_KEK_V1`** ([Back up the vault key](#back-up-the-vault-key-separately)).

## 5. Create the Google OAuth client for your domain

This part is yours to do in a browser; type the client ID and secret into `.env` yourself.

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project and enable the **Gmail API** (**APIs & Services > Library**).
2. **Google Auth Platform**: **Get started**, enter an app name and support email, choose audience **External**. Leave the publishing status on **Testing**.
3. **Audience > Test users**: add the Google account of every pilot user. In Testing mode only test users can consent (up to 100), and Google shows a "Google hasn't verified this app" warning: they choose **Continue**.
4. **Data Access > Add or remove scopes**: `.../auth/gmail.readonly`, `.../auth/gmail.compose`, `.../auth/gmail.send`, plus `openid` and `email`.
5. **Clients > Create client**: **Web application**. Under **Authorized redirect URIs** add exactly the two URIs the setup script printed:
   - `https://gatepoint.example.com/v1/connections/google/callback`
   - `https://gatepoint.example.com/v1/portal/google/callback`
6. Copy the client ID and secret into `.env` as `GATEPOINT_GOOGLE_CLIENT_ID` and `GATEPOINT_GOOGLE_CLIENT_SECRET`.

**Testing mode and refresh tokens.** For an External app in Testing mode, Google expires refresh tokens after **7 days**. Each Gmail connection then shows status `ERROR` and its owner has to reconnect it (**Connect Gmail** again) about weekly. Moving to **In production** needs Google's verification, including a security assessment for the restricted Gmail scopes, which is more than a pilot should take on. If everyone is in one Google Workspace organization you own, an **Internal** app has no 7-day limit and needs no test-user list.

## 6. Start it

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

To type less, add `COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml` as a line in `.env`; then plain `docker compose up -d --build` means the production stack. The first build takes several minutes.

Don't run `docker compose up` with only the base file on this server: it would publish the gateway and web UI on ports 3000 and 5173 with dev defaults.

## 7. Check it

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
curl -fsS https://gatepoint.example.com/readyz
```

`ps` shows `gateway` healthy and `caddy` up, and `/readyz` answers `{"status":"ready"}` through your domain (the database answers too). The first request can take a few seconds while Caddy finishes getting the certificate. If it fails:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs caddy
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs gateway
```

Certificate errors in the Caddy log almost always mean the A record isn't pointing at this server yet, or port 80 or 443 is blocked. The gateway log names any rejected setting (it refuses to start in production without an https `PUBLIC_BASE_URL` and a vault key). Only 80 and 443 should be published: `docker compose ... ps` lists no other host ports.

Open `https://gatepoint.example.com`, sign up with an allow-listed email through **Continue with Google** (or a [sign-up invitation](#4-create-env) link for a password account), and **Connect Gmail** to check the Google client.

## 8. Add the connector

The MCP URL is `https://gatepoint.example.com/mcp`. Each person adds it once and signs in through the consent screen, where they can connect their own Gmail (or do it later in Connections; the tools are listed either way, and until then a call says to connect the account first, so the connector never has to be added again).

- **claude.ai**: in a chat, **+**, **Plugins**, **Add or manage plugins**, then **Add**, **Add custom connector**, paste the URL, **Continue**, **Add**.
- **ChatGPT**: Settings, Apps & Connectors, Advanced settings, turn on **Developer mode**, create a connector with the URL and OAuth.
- **Claude Code**: `claude mcp add --transport http gatepoint https://gatepoint.example.com/mcp`, then `/mcp` and **Authenticate**.

The URL never changes, so none of this is redone when the server restarts.

## Back up

Two separate things need backing up, and they must not be stored together: the database, and the keys, meaning `.env` and the gateway's `/data/secrets.json` in the `gateway-data` volume. Losing the vault key loses every stored Google, GitHub and Slack token.

### The database, nightly

Everything users created lives in Postgres: workspaces, rules, approvals, the audit log and the (encrypted) Gmail and Slack credentials. Save this as `/usr/local/bin/gatepoint-backup.sh` and `chmod +x` it:

```bash
#!/bin/sh
set -eu
cd /opt/gatepoint   # the clone from step 3
dir=/var/backups/gatepoint
mkdir -p "$dir"
out="$dir/gatepoint-$(date +%F).dump"
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U gatepoint -Fc gatepoint > "$out.tmp"
mv "$out.tmp" "$out"
find "$dir" -name 'gatepoint-*.dump' -mtime +14 -delete
```

Run it nightly from `/etc/cron.d/gatepoint-backup` (use the user that runs Docker in place of `deploy`):

```
15 3 * * * deploy /usr/local/bin/gatepoint-backup.sh
```

A dump on the same disk doesn't survive losing the server: copy `/var/backups/gatepoint` off it too (`rclone`, `scp`, or your provider's snapshots). The dump holds personal data (audit entries, email metadata), so treat it like the database.

### Back up the vault key separately

`GATEPOINT_VAULT_KEK_V1` in `.env` encrypts every stored credential. **If you lose it, every stored credential is unreadable** and every user must reconnect their accounts, and the database backups can't help. Copy the value into a password manager, and keep the whole `.env` (it also holds the database password and root admin token) there or in another private place. Don't put it in the same place as the database dumps: with both, a stolen backup can be decrypted.

Read the value on the server without printing the rest of the file:

```bash
grep '^GATEPOINT_VAULT_KEK_V1=' .env
```

### Back up the gateway's secrets file

The gateway keeps the secrets it generated in `/data/secrets.json`, in the `gateway-data` volume: at least the CA key that signs audit checkpoints, and the root admin token and vault key too if `.env` doesn't set them. When the vault key comes from this file, **losing the file makes every stored credential unreadable**, exactly like losing `GATEPOINT_VAULT_KEK_V1`. Copy it off the server after the first start, and keep it with `.env`, away from the database dumps:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml cp gateway:/data/secrets.json ./gatepoint-secrets.json
chmod 600 ./gatepoint-secrets.json
```

The gateway's log says which secrets it generated and where they are, never their values. If `secrets.json` exists but can't be read or parsed, the gateway refuses to start rather than generate new keys. Copy your saved file back into the volume, give it to the gateway's `node` user (a copied-in file belongs to root, which the gateway can't read), and start again:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml cp ./gatepoint-secrets.json gateway:/data/secrets.json
docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm --no-deps -u root --entrypoint sh gateway \
  -c 'chown node:node /data/secrets.json && chmod 600 /data/secrets.json'
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

### Restore a dump

On a fresh server, do steps 1 to 4 first, then put the saved `.env` back (or at least its `GATEPOINT_VAULT_KEK_V1`, and `GATEPOINT_POSTGRES_PASSWORD` for a new database) and, if the vault key came from the gateway's file, the saved `secrets.json` into the `gateway-data` volume. Start only Postgres and load the dump:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d postgres
```

On a running server, stop what uses the database first:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml stop caddy web gateway
```

Then replace the database with the dump and start everything:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres \
  psql -U gatepoint -d postgres -c 'DROP DATABASE IF EXISTS gatepoint WITH (FORCE)' -c 'CREATE DATABASE gatepoint'
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres \
  pg_restore -U gatepoint -d gatepoint --no-owner < /var/backups/gatepoint/gatepoint-2026-01-15.dump
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

Try a restore once, on a spare machine, before you need it. Credentials in a restored database only decrypt with the same vault key (`GATEPOINT_VAULT_KEK_V1`, or `VAULT_KEK_V1` in `secrets.json`).

## Update

Take a dump first (run the backup script). Then:

```bash
git fetch --tags
git checkout v0.3.0   # the tag or commit you have chosen
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
curl -fsS https://gatepoint.example.com/readyz
```

The gateway applies new database migrations when it starts. They can't be undone: to go back, check out the old tag and restore the dump you took before updating. Caddy's certificates live in a Docker volume and survive the rebuild.

## Stop

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml down
```

stops the stack and keeps the database, the gateway's secrets and the certificates. `down -v` also deletes the volumes, meaning every workspace, connection and audit entry, the gateway's `secrets.json` and Caddy's certificate: take a dump and a copy of `secrets.json` first and be sure.

## No open ports: a Cloudflare named tunnel

If you can't open ports 80 and 443 (a laptop, a home network), run `cloudflared` instead of Caddy. With the services named in the command below, nothing listens on the host at all (the override drops the base file's ports, including its `127.0.0.1` ones); `--profile cloudflare-named` on its own would start Caddy too, on 80 and 443. `cloudflared` connects out to Cloudflare, which terminates TLS. You need a free Cloudflare account with your domain's DNS on it.

1. In Cloudflare **Zero Trust > Networks > Tunnels**, create a tunnel, copy its token, and add a **public hostname**: `gatepoint.example.com`, service type **HTTP**, URL `web:80`.
2. Do steps 3 to 5 above. In step 5 use the same two redirect URIs.
3. Type the token into `.env` yourself as `GATEPOINT_TUNNEL_TOKEN`.
4. Start the services by name, so Caddy stays off:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile cloudflare-named \
  up -d --build postgres gateway web cloudflared
```

Cloudflare sends `X-Forwarded-Proto: https`, so the gateway treats requests as secure. The URL is as stable as the tunnel's hostname. Cloudflare sits in the path of all traffic, including the OAuth flows; that is a trade you make for not opening ports. Backups, updates and stopping work as above, always naming the same four services for `up`.

## What "dev-grade" means for a pilot

The Docker images in this repository were built for local development and CI, and the production override doesn't change that. Plainly:

- **No hardening pass.** The gateway image runs the app with `tsx` and the Prisma CLI at startup, and installs dev tooling in the runtime stage; the web image is stock `nginx:alpine` serving a Vite build. Base images are not pinned by digest and nothing scans or signs them.
- **One of everything.** One server, one gateway process, one Postgres in a container on the same disk. No failover, no zero-downtime deploy (an update restarts the gateway for a few seconds), rate limits are kept in the gateway's memory.
- **No monitoring or alerts.** Nothing tells you when it is down, the disk is full, or a backup fails. Look at `/readyz` and the backup folder yourself, or point an uptime checker at `/readyz`.
- **You patch the server.** OS updates, Docker updates and image rebuilds (`git pull` of a newer tag, then `up -d --build`) are yours.
- **Google is in Testing mode**, so Gmail connections break weekly (see step 5) and only the test users you list can use it.
- **No support or SLA.**

That is acceptable for about ten people you know, who understand it is a pilot, on data you could live without for a day: set the sign-up allow-list, keep `.env` and the vault key private, take the nightly dump off the server, and don't connect mailboxes that hold anything you couldn't recover from. It is not enough for a public launch or for people who are not told what they are using.
