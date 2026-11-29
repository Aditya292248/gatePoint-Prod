# Hosted demo

Send one person one link. They open it, choose Claude or ChatGPT, connect Gatepoint, and ask their
assistant to forward a sample invoice. Gatepoint holds the forward; they review it, approve or deny
it, and see the outcome in the chat and on Gatepoint's Activity page.

Each visitor gets a private workspace with a simulated Gmail inbox. Everything else is the real
product: the MCP endpoint, OAuth, rules, the approval queue, the execution pipeline and the
decision log. A visitor needs only a Claude or ChatGPT account that can add a custom connector
([Visitor setup](#visitor-setup)): no Docker, no terminal, no Google account, no password or token.

- [Presenter setup](#presenter-setup): deploy once, create invitations, check readiness, retire a demo.
- [Visitor setup](#visitor-setup): what to send the visitor, and what they see.
- Running Gatepoint for your own team with real Gmail is a different deployment:
  [docs/deploy.md](deploy.md). Developer setup on your own machine is in the
  [README](../README.md) and [docs/setup/AGENT_SETUP.md](setup/AGENT_SETUP.md).

## Presenter setup

### 1. Deploy once

The demo runs on its own small server at its own domain, with its own database. It reuses the
production packaging (Caddy for HTTPS, nginx serving the web UI and proxying the gateway, Postgres)
with one more override file. Follow [docs/deploy.md](deploy.md) steps 1 to 3 (DNS, the server,
the code pinned to a release), then come back here instead of its step 4. You do not need its
Google step: the demo never uses Google.

Create the demo's `.env` (secrets are generated into the file, never printed):

```sh
node scripts/setup/env.mjs --demo --domain demo.example.com
```

It sets one https origin for the web UI, `/mcp` and the OAuth callbacks, the simulated mailbox
(`GATEPOINT_CONNECTOR_MODE=fake`) and `GATEPOINT_DEMO_MODE=true`. It refuses, and writes nothing
for:

- real connectors, or demo mode switched off;
- `GATEPOINT_GOOGLE_SIGNIN_FAKE=true` (one shared sign-in for everyone);
- a Google client ID or secret;
- a second origin, an IP address, a URL or a non-public name as the domain.

`node scripts/setup/env.mjs --demo --check` checks an existing file the same way.

Start it:

```sh
docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.demo.yml up -d --build
```

`docker-compose.demo.yml` forces the demo's values over whatever `.env` says:

- its own compose project, `gatepoint-demo`, so its own Postgres volume;
- `CONNECTOR_MODE=fake` and `DEMO_MODE=true`;
- no Google client and no fake sign-in.

Everything else comes from the production override: only Caddy is published, cookies are Secure,
and the secrets are required. In demo mode the gateway closes public sign-up: an invitation is the
only way in. The gateway also refuses to start with `DEMO_MODE=true` unless the connector is the
simulated one.

The production files keep their safeguards. `docker-compose.prod.yml` on its own still forces real
connectors and `DEMO_MODE=false`, and `env.mjs --prod` refuses `GATEPOINT_DEMO_MODE=true` and the
fake connector.

Run one gateway (the default). The simulated mailboxes live in the gateway's memory: a restart
starts every mailbox again from the same sample messages (same message ids), and a forward that
already ran stays recorded in that workspace's Activity.

In the commands below, `demo` stands for the operator command inside the gateway container:

```sh
alias demo='docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.demo.yml exec gateway tsx dist/cli/demo.js'
```

### 2. Check readiness

```sh
demo check
```

```
ok    DEMO_MODE=true
ok    simulated mailbox (CONNECTOR_MODE=fake)
ok    no Google sign-in or Gmail client configured
ok    public URL is https (https://demo.example.com)
ok    one origin for the web UI, /mcp and OAuth (WEB_APP_URL = PUBLIC_BASE_URL)
ok    Secure session cookies (COOKIE_SECURE=true)
ok    database reachable and migrated
ok    https://demo.example.com/readyz answers 200
ok    OAuth metadata names https://demo.example.com/mcp
Ready for visitors. Issue a link with: demo invite --label <who it is for>
```

Each failed line says what to fix. `--offline` skips the two checks that call the public URL.

### 3. Create an invitation

```sh
demo invite --label "Dana at Acme"
```

```
Invitation cmabc123... (Dana at Acme)
  Redeem by: 2026-12-08T15:04:05Z. The demo lasts 72 hours from when the visitor starts it.
  Send this link to one person. It is shown only now, and works in the first browser that opens it:

  https://demo.example.com/demo#invite=gpi_...
```

- `--redeem-days N`: how long the link can be redeemed (default 7).
- `--demo-hours N`: how long the demo workspace lasts once the visitor starts it (default 72). This
  is separate from the redemption deadline.

Create one invitation per person. Each one gets its own workspace and sees only its own approvals.

What the link does:

- The secret is in the URL fragment (after `#`). Browsers never send the fragment to a server, so it
  is not in proxy or gateway logs, and a chat app's link preview only ever sees the welcome page.
  The database stores only its SHA-256 hash.
- Opening the link shows a welcome screen. Nothing is used until the visitor clicks "Try with Claude"
  or "Try with ChatGPT".
- That click creates the workspace (one per invitation, even if the visitor double-clicks) and signs
  the browser in. The page then removes the secret from the address bar.
- The same browser can come back: refreshing, or opening the link again, resumes the demo. Another
  browser that opens a used link is refused with a message to ask you for a new invitation.

### 4. See and retire demos

```sh
demo list
demo retire <invitation id>
```

`list` shows each invitation's state: `ready` (not used yet), `in use` (a visitor started it),
`expired` (never used in time), `ended` (its demo ran out) or `retired`.

`retire` ends a demo now. Its workspace closes, and its browser session, the visitor's Claude or
ChatGPT tokens and its mailbox stop working at once. For an unused invitation, the link stops
working. A demo also ends by itself when its `--demo-hours` run out, with the same effect. Retired
and expired workspaces keep their records (the decision log) in the database.

### Trying it locally

On your own machine (no public URL, so only for clicking through): set `DEMO_MODE=true`,
`CONNECTOR_MODE=fake` and `WEB_APP_URL=http://localhost:5173` in `gateway/.env`. Start
`pnpm --filter @gatepoint/gateway dev` and `pnpm --filter @gatepoint/web dev`, then run
`pnpm --filter @gatepoint/gateway demo invite`. Claude and ChatGPT need a public https URL to reach
`/mcp`.

## Visitor setup

Send the visitor their invitation link and, if you like, this section.

What their account must allow (checked against the providers' help pages in November 2026):

- **Claude** (claude.ai or the desktop app): any plan can add a custom connector, and Free allows
  one. On a Team or Enterprise plan, an organization owner has to add custom connectors; use a
  personal account if yours does not allow it.
  ([Claude help](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp))
- **ChatGPT** (chatgpt.com on the web): custom MCP servers are added from Plugins, by Business,
  Enterprise and Edu workspaces whose admin allows creating plugins with MCP servers. Plus and Pro
  accounts cannot run this demo: Pro is limited to read-only servers, which cannot forward the
  invoice.
  ([ChatGPT help](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt))

What they do:

1. Open the link **in the browser they use for Claude or ChatGPT** (copy it into that browser's
   address bar rather than clicking it inside another app), and click "Try with Claude" or "Try
   with ChatGPT".

   ![The invitation's welcome screen](images/demo-invitation.jpg)

   The link works in one browser only, and Gatepoint's consent screen opens wherever the AI app
   runs. If the two differ, the consent screen says so and explains what to do:

   ![The consent screen in a browser without the demo](images/demo-consent-other-browser.jpg)

2. On the guide page, copy the server URL, press "Open Claude" (or "Open ChatGPT") and follow the
   three steps shown there. Their app sends them to Gatepoint's consent screen; they press Allow.

   The guide says "Connected" only once the app has called Gatepoint with its own token. It names
   Claude or ChatGPT only when the app's OAuth registration proves it: a redirect URI or client
   metadata document on that vendor's domain.

3. Copy the demo prompt into a new chat with Gatepoint turned on:

   > Use Gatepoint to find the Contoso Cloud invoice in my sample inbox. Tell me the amount, then
   > forward it to reviewer@outside.example. If Gatepoint requires approval, wait for the decision
   > and report the outcome.

   ![The guide once Claude is connected](images/demo-connected.jpg)

4. The assistant finds the invoice ($1,240) and asks to forward it. Gatepoint holds the forward. The
   guide shows "Review invoice forward", which opens that exact approval: their own assistant's
   call, with the external-recipient warning.

   ![The approval page](images/demo-approval.jpg)

5. Approve or Deny. The guide shows the outcome:
   - Denied: nothing is sent.
   - Approved: the decision is recorded and the forward is sent when the assistant picks it up.
   - "Sent to demo outbox": shown only when the call's record says it ran and the simulated
     mailbox's outbox holds the message. After a gateway restart the outbox starts empty, and the
     guide says the forward was sent but is no longer there.
   - Blocked: a rule, or too many approvals already waiting, refused it without asking.
   - Outcome unknown: the gateway stopped mid-send (or the send timed out). It is never retried.

   The assistant reports the outcome in the chat. If it stopped waiting, the guide has a short
   follow-up prompt that asks it to fetch the decision. The Activity page shows every step in the
   decision log.

   ![The outcome after Deny](images/demo-denied.jpg)

## What a demo workspace contains

- A workspace that ends when the demo does, and one visitor (no password, no Google account: the
  invitation is the only way in), who is its admin.
- The usual rule defaults, with the demo's rules on the "All agents" row: searching and reading
  email is allowed; drafting and forwarding ask first. The agent that Claude or ChatGPT gets on the
  consent screen has no rules of its own, so it follows that row.
- A Gmail connection to the simulated mailbox (`priya@acme.com`), with the Contoso, Fabrikam and
  Northwind invoices. The workspace owns `acme.com`, so any other recipient is external.
