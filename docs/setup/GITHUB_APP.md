# Create the GitHub App for "Connect GitHub"

Gatepoint connects GitHub accounts through a **GitHub App** that you create once per Gatepoint server. Each person who connects installs the app on the repositories they pick and authorizes it. The gateway keeps their user token in the credential vault and makes the GitHub calls itself. Agents never see the token.

Why a GitHub App and not an OAuth App:

- **The person picks the repositories.** At install, GitHub asks "All repositories" or "Only select repositories". An OAuth App's `repo` scope reaches every private repository the person can see.
- **Tokens expire.** A user token lasts 8 hours and comes with a refresh token (6 months, single use). The gateway refreshes it as needed and stores the new pair each time.
- **The permissions are fixed by the app.** Gatepoint can't do more than the permissions you give the app below, whatever an agent asks for.

This is a step for a person with a GitHub account. Coding agents: stop here and ask the human to do it. Don't create the app or enter its credentials yourself.

## 1. Create the app

Open **https://github.com/settings/apps/new**. To create it for an organization, use `https://github.com/organizations/<org>/settings/apps/new` instead.

| Field                                                  | Value                                                                                                                                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub App name                                        | Any unique name, e.g. `Gatepoint (acme)`. It decides the app's URL name (the _slug_).                                                                                                     |
| Homepage URL                                           | Your Gatepoint web UI, e.g. `https://gatepoint.example.com` or `http://localhost:5173`.                                                                                                   |
| Callback URL                                           | `<PUBLIC_BASE_URL>/v1/connections/github/callback`, e.g. `https://gatepoint.example.com/v1/connections/github/callback`. Locally: `http://localhost:3000/v1/connections/github/callback`. |
| Expire user authorization tokens                       | **On** (the default). Gatepoint refuses tokens without a refresh token.                                                                                                                   |
| Request user authorization (OAuth) during installation | **On.** After installing, GitHub sends the person straight back to Gatepoint. The Setup URL field is then unused.                                                                         |
| Enable Device Flow                                     | Off.                                                                                                                                                                                      |
| Webhook → Active                                       | **Off.** Gatepoint doesn't use webhooks.                                                                                                                                                  |

**Repository permissions** (leave all others at "No access"):

| Permission    | Access                                  |
| ------------- | --------------------------------------- |
| Contents      | Read and write                          |
| Issues        | Read and write                          |
| Pull requests | Read and write                          |
| Metadata      | Read-only (GitHub sets this one itself) |

**Account permissions:** none. **Subscribe to events:** none.

**Where can this GitHub App be installed?** Choose "Only on this account" while you try it out. Choose "Any account" if other people's GitHub accounts or organizations should be able to connect.

Click **Create GitHub App**.

## 2. Collect its settings

On the app's **General** page:

- **App ID**: a number. This is `GITHUB_APP_ID`.
- **Client ID**: starts with `Iv`. This is `GITHUB_APP_CLIENT_ID`.
- **Client secrets → Generate a new client secret**: shown once. This is `GITHUB_APP_CLIENT_SECRET`. Treat it like a password.
- **Public link** (`https://github.com/apps/<slug>`): the part after `/apps/` is `GITHUB_APP_SLUG`.

You don't need to generate a private key: Gatepoint only uses user tokens.

## 3. Give them to the gateway

With Docker Compose, add these to the repository's `.env` in your own editor:

```bash
GATEPOINT_GITHUB_APP_ID=123456
GATEPOINT_GITHUB_APP_CLIENT_ID=Iv23li...
GATEPOINT_GITHUB_APP_CLIENT_SECRET=...
GATEPOINT_GITHUB_APP_SLUG=gatepoint-acme
```

Running the gateway directly (`pnpm dev`): use the same names without the `GATEPOINT_` prefix in `gateway/.env`. The four go together: setting only some of them stops the gateway at startup with a message that says which ones are missing.

The callback URL defaults to `<PUBLIC_BASE_URL>/v1/connections/github/callback`. If the app's Callback URL is anything else, set `GITHUB_REDIRECT_URI` to exactly the same value. `VAULT_KEK_V1` must be set too: the tokens are stored in the credential vault.

Restart the gateway (`docker compose up -d gateway`). In the web UI, **Connections → Gateway setup** now shows GitHub as **Configured**.

## 4. Try it

1. In the web UI, open **Connections** and click **Connect account** in the GitHub panel.
2. GitHub asks you to authorize the app.
3. The first time, Gatepoint then sends you to the app's install page. Pick the account and the repositories agents may use, and click **Install & Authorize**.
4. You land back on Connections with your GitHub login listed.

Later connects skip the install page while the app stays installed.

**Changing the repositories:** do it on GitHub (Settings → Applications → Installed GitHub Apps → the app → Configure). Nothing changes in Gatepoint: the connection reaches whatever the installation covers.

**Disconnect** in Gatepoint deletes the app's authorization at GitHub, which revokes its tokens, and deletes them from the vault. The app stays installed on the repositories: uninstall it on GitHub if you want that too.

## Without a GitHub App

With `CONNECTOR_MODE=fake`, **Connect account** stores a demo connection (`gatepoint-demo`) without contacting GitHub, and no app or vault key is needed. Use it for demos and tests only.

## Troubleshooting

| What Connections says                                                   | Why                                                                                                                          | Fix                                                                                                                      |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| GitHub "isn't set up on this Gatepoint yet"                             | The four `GITHUB_APP_*` values aren't set, or no `VAULT_KEK_V1`.                                                             | Step 3, then restart the gateway.                                                                                        |
| GitHub shows `The redirect_uri is not associated with this application` | The Callback URL differs from what the gateway sends.                                                                        | Make the app's Callback URL and `GITHUB_REDIRECT_URI` (or `<PUBLIC_BASE_URL>/v1/connections/github/callback`) identical. |
| "didn't give Gatepoint lasting access"                                  | "Expire user authorization tokens" is off.                                                                                   | Turn it on in the app's settings, then connect again.                                                                    |
| "wasn't installed on any GitHub account"                                | The install page was closed, or "Request user authorization (OAuth) during installation" is off, so GitHub didn't come back. | Turn that setting on, then connect again. If the app is already installed, connecting again just works.                  |
| "waiting for an owner of that GitHub organization"                      | You asked to install on an organization you don't own.                                                                       | An owner approves it on GitHub, then connect again.                                                                      |
| "opened twice or came from another window"                              | The connect was finished in a different browser than it was started in, or reused.                                           | Click Connect account again in the same browser.                                                                         |
| A connection shows **Error**: "sign-in … expired or was revoked"        | The app was uninstalled or its authorization revoked on GitHub, or six months passed without use.                            | Reconnect.                                                                                                               |
