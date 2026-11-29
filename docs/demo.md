# Hosted demo: invitations

The hosted demo lets you send one person one link. They open it, choose Claude or ChatGPT, and get a
private Gatepoint workspace of their own with a simulated Gmail inbox. Everything else is the real
product: the MCP endpoint, OAuth, rules, the approval queue and the decision log.

The demo needs a gateway started with `DEMO_MODE=true` and `CONNECTOR_MODE=fake`. The gateway
refuses `DEMO_MODE=true` with real connectors, and with `GOOGLE_SIGNIN_FAKE=true` (that would sign
every visitor in as one shared user).

## Issue an invitation

Run the operator command where the gateway runs, with the gateway's environment. From a checkout
(local development, the gateway's `.env` in `gateway/`):

```sh
pnpm --filter @gatepoint/gateway demo invite --label "Dana at Acme"
```

Inside the gateway container of a docker compose stack:

```sh
docker compose exec gateway tsx dist/cli/demo.js invite --label "Dana at Acme"
```

It prints the link once:

```
Invitation cmabc123... (Dana at Acme)
  Redeem by: 2026-12-08T15:04:05Z. The demo lasts 72 hours from when the visitor starts it.
  Send this link to one person. It is shown only now, and works in the first browser that opens it:

  https://demo.example.com/demo#invite=gpi_...
```

- `--redeem-days N`: how long the link can be redeemed (default 7).
- `--demo-hours N`: how long the demo workspace lasts once the visitor starts it (default 72). This
  is separate from the redemption deadline.

The link uses `WEB_APP_URL`. The command refuses to print one unless that is an https URL (or
`localhost`, for local development).

### What the link does

- The secret is in the URL fragment (after `#`). Browsers never send the fragment to a server, so it
  is not in proxy or gateway logs, and a chat app's link preview only ever sees the welcome page.
  The database stores only its SHA-256 hash.
- Opening the link shows a welcome screen. Nothing is used until the visitor clicks "Try with Claude"
  or "Try with ChatGPT".
- That click creates the workspace (one per invitation, even if the visitor double-clicks) and signs
  the browser in. The page then removes the secret from the address bar.
- The same browser can come back: refreshing, or opening the link again, resumes the demo. Another
  browser that opens a used link is refused with a message to ask you for a new invitation.

## See and retire invitations

```sh
pnpm --filter @gatepoint/gateway demo list
pnpm --filter @gatepoint/gateway demo retire <invitation id>
```

(In a container: `docker compose exec gateway tsx dist/cli/demo.js list`, and so on.)

`list` shows each invitation's state: `ready` (not used yet), `in use` (a visitor started it),
`expired` (never used in time), `ended` (its demo ran out) or `retired`.

`retire` ends a demo now: its workspace closes, and its browser session, the visitor's Claude or
ChatGPT tokens and its mailbox stop working at once. For an unused invitation, the link stops
working. A demo also ends by itself when its `--demo-hours` run out, with the same effect. Retired
and expired workspaces keep their records (the Activity page's decision log) in the database.

## What a demo workspace contains

- A workspace that ends when the demo does, and one visitor (no password, no Google account: the
  invitation is the only way in), who is its admin.
- The usual rule defaults, with the demo's rules on the "All agents" row: searching and reading
  email is allowed; drafting and forwarding ask first. The agent that Claude or ChatGPT gets on the
  consent screen has no rules of its own, so it follows that row.
- A Gmail connection to the simulated mailbox (`priya@acme.com`), with the Contoso, Fabrikam and
  Northwind invoices. The workspace owns `acme.com`, so any other recipient is external.

The simulated mailbox lives in the gateway's memory. Run one gateway for the demo: a restart starts
every mailbox again from the same sample messages (same message ids), and a forward that already ran
stays recorded in the workspace's activity.
