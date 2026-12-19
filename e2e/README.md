# Staging smoke test

One Playwright test (`staging.spec.ts`) that runs the whole product against a deployed Gatepoint,
by default staging at https://gatepoint-staging.fly.dev. It uses a real sign-up, a real GitHub
connection and real MCP tool calls. It is not part of `pnpm test` or CI: run it by hand, or from the
manual **E2E staging smoke** workflow.

## What it does

It signs up a new account (staging has open sign-up), connects GitHub with the test account,
connects an MCP client over OAuth, gives that agent **List repositories** Allow and **Open an
issue** Ask on the Permissions page, then calls both tools. It approves the held write in the
dashboard and checks that the issue was created exactly once and that Logs shows both decisions.
At the end it closes the issue and disconnects GitHub. The account and workspace stay, because
Gatepoint cannot delete them yet.

## One-time setup

1. **A test GitHub account.** Use a dedicated account, never a personal one.
2. **A throwaway repository** owned by that account. Install staging's GitHub App on that
   repository only.
3. **A fine-grained token** for the test account, limited to that repository, with
   _Issues: Read and write_. The test uses it to count and close its issue. Gatepoint never sees it.
4. **The saved GitHub session.** GitHub's login has 2FA and device checks, so you sign in by hand once:

   ```sh
   pnpm install
   pnpm --filter @gatepoint/e2e exec playwright install chromium
   pnpm e2e:github-login
   ```

   A browser opens on github.com. Sign in as the test account. The session is saved to
   `e2e/.auth/github.json`, which git ignores. Treat that file like a password. GitHub ends the
   session after a few weeks, or when you sign out: run this step again when the test says so.
   The first run shows GitHub's **Authorize** page for the app, and the test clicks it.

## Run it

Set these in your shell, or put them in `e2e/.env.e2e`, which git ignores. Variables set in the
shell win over the file. `.env.e2e.example` lists the names:

| Variable                   |                                                                                |
| -------------------------- | ------------------------------------------------------------------------------ |
| `E2E_BASIC_AUTH_PASSWORD`  | Staging's site password. The user is `E2E_BASIC_AUTH_USER`, default `staging`. |
| `E2E_GITHUB_REPO`          | `owner/name` of the throwaway repository.                                      |
| `E2E_GITHUB_TOKEN`         | The fine-grained token from step 3.                                            |
| `E2E_GITHUB_STORAGE_STATE` | Optional. Defaults to `e2e/.auth/github.json`.                                 |
| `E2E_BASE_URL`             | Optional. Defaults to `https://gatepoint-staging.fly.dev`.                     |

```sh
pnpm e2e:staging
```

A run takes about two minutes. Most of that is the approval hold, 45 s on staging. Traces and
videos are off, so no headers or cookies are written to disk. On a failure, Playwright saves a
screenshot under `e2e/test-results/`.

## From GitHub Actions

The **E2E staging smoke** workflow runs only when started by hand (`workflow_dispatch`). It needs
these repository secrets: `E2E_BASIC_AUTH_PASSWORD`, `E2E_GITHUB_REPO`, `E2E_GITHUB_TOKEN`, and
`E2E_GITHUB_STORAGE_STATE_B64`. The last one is the saved session, base64-encoded:

```sh
base64 -w0 e2e/.auth/github.json
```

GitHub may challenge a session that is used from a runner's IP address. If the workflow stops on
GitHub's login, run the test locally instead.
