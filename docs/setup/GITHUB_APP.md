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
| Homepage URL                                           | Your Gatepoint web UI, e.g. `https://gatepoint.example.com` or `http://localhost:5173`. Any valid URL works.                                                                              |
| Redirect URI                                           | `<PUBLIC_BASE_URL>/v1/connections/github/callback`, e.g. `https://gatepoint.example.com/v1/connections/github/callback`. Locally: `http://localhost:3000/v1/connections/github/callback`. |
| Allow wildcard matching                                | **Off.**                                                                                                                                                                                  |
| Expire user authorization tokens                       | **On** (the default). Gatepoint refuses tokens without a refresh token.                                                                                                                   |
| Request user authorization (OAuth) during installation | **On.** After installing, GitHub sends the person straight back to Gatepoint.                                                                                                             |
| Enable Device Flow                                     | Off.                                                                                                                                                                                      |
| Setup URL                                              | Leave empty.                                                                                                                                                                              |
| Redirect on update                                     | Off.                                                                                                                                                                                      |
| Webhook → Active                                       | **Unchecked.** Gatepoint doesn't use webhooks, so leave Webhook URL and Secret empty.                                                                                                     |

The app can hold up to 10 Redirect URIs, e.g. one for a local test stack and one for production. Put the one you use **first**: after the install page, GitHub returns to the first Redirect URI in the list, whichever one the connect started from.

**Repository permissions** (leave all others at "No access"):

| Permission    | Access                                  |
| ------------- | --------------------------------------- |
| Contents      | Read and write                          |
| Issues        | Read and write                          |
| Pull requests | Read and write                          |
| Metadata      | Read-only (GitHub sets this one itself) |

A permission you select may start at "Read-only": set the first three to **Read and write**, or agents can read but not open or update issues, comment, commit, create branches, or open, review or merge pull requests. Leave **Workflows** at "No access" on purpose: without it, GitHub refuses any change to `.github/workflows` files made with the token.

**Organization, account and enterprise permissions:** none.

**Where can this GitHub App be installed?** Choose "Only on this account" while you try it out. Choose "Any account" if other people's GitHub accounts or organizations should be able to connect.

Click **Create GitHub App**.

## 2. Collect its settings

On the app's **General** page:

- **App ID**: a number. This is `GITHUB_APP_ID`.
- **Client ID**: starts with `Iv`. This is `GITHUB_APP_CLIENT_ID`.
- **Client secrets → Generate a new client secret**: shown once. This is `GITHUB_APP_CLIENT_SECRET`. Treat it like a password.
- **Public link** (`https://github.com/apps/<slug>`): the part after `/apps/` is `GITHUB_APP_SLUG`. The settings page's own address, `https://github.com/settings/apps/<slug>`, shows it too.

You don't need to generate a private key: Gatepoint only uses user tokens.

## 3. Give them to the gateway

> **Before you expose a fresh server publicly**, set `SIGNUP_ALLOWED_EMAILS` (see the README's "Limit who can sign up") and sign up yourself first. With open sign-up, whoever creates the first account becomes the instance admin and can replace these values with a GitHub App they control.

In the web UI, open **Connections → Gateway setup** (you need to be an admin of the first workspace signed up on this server), fill in the four values under **GitHub** and click **Save GitHub**. It applies at once: no restart. The client secret is stored encrypted with the credential vault's key, so `VAULT_KEK_V1` must be set on the gateway; once saved it shows as "•••• set", and **Replace** changes it. The same panel lists the callback URL to give the app in step 1, with a copy button. Saving first asks GitHub whether it accepts the client ID and secret, and whether the App ID and slug belong to that app (the button reads "Checking with GitHub…"); if GitHub refuses them, nothing is saved and the form says which fields to fix.

Or set them in the environment instead. Environment variables win over the dashboard: while they are set, Gateway setup shows GitHub as **Set by environment (read-only)**. With Docker Compose, add these to the repository's `.env` in your own editor:

```bash
GATEPOINT_GITHUB_APP_ID=123456
GATEPOINT_GITHUB_APP_CLIENT_ID=Iv23li...
GATEPOINT_GITHUB_APP_CLIENT_SECRET=...
GATEPOINT_GITHUB_APP_SLUG=gatepoint-acme
```

Running the gateway directly (`pnpm dev`): use the same names without the `GATEPOINT_` prefix in `gateway/.env`. The four go together: setting only some of them stops the gateway at startup with a message that says which ones are missing.

The redirect URI defaults to `<PUBLIC_BASE_URL>/v1/connections/github/callback`. If the app's Redirect URI is anything else, set `GITHUB_REDIRECT_URI` to exactly the same value: GitHub compares them character for character. `VAULT_KEK_V1` must be set too: the tokens are stored in the credential vault.

After changing the environment, restart the gateway (`docker compose up -d gateway`). Either way, **Connections → Gateway setup** then shows GitHub as configured.

## 4. Try it

1. In the web UI, open **Connections** and click **Connect account** in the GitHub panel.
2. GitHub asks you to authorize the app.
3. The first time, Gatepoint then sends you to the app's install page. Pick the account, choose **Only select repositories** and the repositories agents may use, and click **Install & Authorize**. "All repositories" lets agents reach every repository on the account, private ones included.
4. You land back on Connections with your GitHub login listed.

Later connects skip the install page while the app stays installed.

**Changing the repositories:** do it on GitHub (Settings → Applications → Installed GitHub Apps → the app → Configure). Nothing changes in Gatepoint: the connection reaches whatever the installation covers.

**Disconnect** in Gatepoint deletes the app's authorization at GitHub, which revokes its tokens, and deletes them from the vault. The app stays installed on the repositories: uninstall it on GitHub if you want that too.

## Without a GitHub App

With `CONNECTOR_MODE=fake`, **Connect account** stores a demo connection (`gatepoint-demo`) without contacting GitHub, and no app or vault key is needed. Use it for demos and tests only.

## Troubleshooting

| What Connections says                                                   | Why                                                                                                                          | Fix                                                                                                                      |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| GitHub "isn't set up on this Gatepoint yet"                             | The four values aren't saved in Gateway setup or set as `GITHUB_APP_*`, or no `VAULT_KEK_V1`.                                | Step 3.                                                                                                                  |
| GitHub shows `The redirect_uri is not associated with this application` | The app's Redirect URI differs from what the gateway sends.                                                                  | Make the app's Redirect URI and `GITHUB_REDIRECT_URI` (or `<PUBLIC_BASE_URL>/v1/connections/github/callback`) identical. |
| "didn't give Gatepoint lasting access"                                  | "Expire user authorization tokens" is off.                                                                                   | Turn it on in the app's settings, then connect again.                                                                    |
| "wasn't installed on any GitHub account"                                | The install page was closed, or "Request user authorization (OAuth) during installation" is off, so GitHub didn't come back. | Turn that setting on, then connect again. If the app is already installed, connecting again just works.                  |
| "waiting for an owner of that GitHub organization"                      | You asked to install on an organization you don't own.                                                                       | An owner approves it on GitHub, then connect again.                                                                      |
| "opened twice or came from another window"                              | The connect was finished in a different browser than it was started in, or reused.                                           | Click Connect account again in the same browser.                                                                         |
| A connection shows **Error**: "sign-in … expired or was revoked"        | The app was uninstalled or its authorization revoked on GitHub, or six months passed without use.                            | Reconnect.                                                                                                               |
