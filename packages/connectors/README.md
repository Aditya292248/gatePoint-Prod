# @gatepoint/connectors

Connector definitions for the Gatepoint gateway: what each connector action is, which arguments it
takes, which policy facts the gateway derives from those arguments, and how it calls the upstream
service. Private workspace package. It has no database, vault or HTTP code; the gateway supplies the
upstream client (built from the user's vaulted OAuth token) and runs policy between `derive` and
`execute`. `zod` is a peer dependency, like in `@gatepoint/policy`.

## Actions

An action (`ActionDefinition`, `src/types.ts`) has:

| Field         | Purpose                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------- |
| `id`          | `<connector>.<action>`, e.g. `gmail.forward`. Listed over MCP as `gmail_forward` (`mcpToolName`). |
| `verb`        | One of `read`, `create`, `update`, `send`, `delete`: the rule grid's columns.                     |
| `riskTier`    | `READ`, `WRITE` or `DESTRUCTIVE`.                                                                 |
| `description` | Written for the model, e.g. "May need your approval for external recipients."                     |
| `annotations` | MCP `readOnlyHint` / `destructiveHint`.                                                           |
| `args`        | zod schema, strict: unknown fields are rejected. `actionInputSchema` exports it as JSON Schema.   |
| `result`      | zod schema of what `execute` returns (`actionOutputSchema`).                                      |
| `scopes`      | Upstream OAuth scopes (or GitHub App permissions) the action needs.                               |
| `lookup`      | Optional. Reads upstream state a fact depends on (a repo's default branch) through the client.    |
| `derive`      | Validated args + tenant settings + `lookup`'s result → facts. Makes no upstream calls itself.     |
| `target`      | Optional. Validated args + `lookup`'s result → the concrete target (`{ repo, branch }`).          |
| `execute`     | Calls the upstream service through the connector's client interface, on `ctx.target` if set.      |
| `example`     | Arguments that run against the connector's fake. The conformance suite runs every one.            |
| `wording`     | Optional. How the dashboard words it: `phrase`, `noun`, `quotedArg`, `summary`, `preview`.        |

`deriveFacts(action, args, { client, tenantVerifiedDomains })` runs `lookup` (when the action has one)
and then `derive`; callers holding a client use it instead of calling `derive` directly.
`derivePolicyInputs` also returns the action's `target` from the same read (the branch an omitted one
resolves to). Pass it to `execute` as `ctx.target`: an action with a `target` writes there and resolves
nothing again, and throws without it, so what runs is what policy decided on. An action with a
`lookup` throws in `derive` when its result is missing, so skipping it fails closed. `runAction` validates,
derives and executes with no policy step, for tests and the fake.

## Connectors and the dashboard

A connector (`ConnectorManifest`) lists its actions and describes itself to the web dashboard, which
reads everything per connector from `GET /v1/dashboard/rules` (`connectors[]`, and each action's
`scopes`). A new connector needs no web UI change:

| Field              | Dashboard use                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `id`, `name`       | Its Connections panel and its column group in Permissions.                                         |
| `description`      | One sentence on what connecting an account lets agents do (an empty Connections panel).            |
| `verbLabels`       | Permission column names per verb, e.g. `{ read: "Read email" }`; others keep "Read", "Create"...   |
| `connect`          | `{ provider, path }`: the gateway route that starts "Connect account". Omit it until there is one. |
| `icon`             | One of `CONNECTOR_ICONS` (`"mail"`, `"calendar"`, ...). Default `"plug"`.                          |
| `status`           | `"beta"` while the connector has not been tested against the real service; the dashboard marks it. |
| `fake`             | A fresh in-process client seeded with demo data (CONNECTOR_MODE=fake, tests, conformance).         |
| `client`           | `{ create, errorKind }`: the real client, given tokens by the gateway (see "Adding a connector").  |
| `untrustedContent` | What the tools return that other people wrote ("emails"), for the MCP instructions.                |

The connect route returns to the web app with `?connected=<id>` or `?error=<code>&connector=<id>`. Without
`connect`, the Connections panel says connecting isn't available yet. The gateway reports whether the
provider is set up (`connect.available`: for `google`, a Google OAuth client and a vault key).

On Connections, "Agents can" lists the action titles whose `scopes` the account granted. Approvals word
what approving does from the action's `title`.

## Adding a connector

See [docs/connectors.md](../../docs/connectors.md): the files, declarations and tests a connector needs.
In short: a folder exported from `src/index.ts` with one `export *` line (which puts it under
`src/conformance.test.ts`), and its manifest added to `CONNECTORS` in `src/connectors.ts` (which wires it
into the gateway). A connection serves an action when its granted scopes cover the action's
(`grantsAction`: the same scope, `X` for `X.readonly`, or a higher GitHub permission level). Every action
starts from its risk tier for every agent: READ Allow, WRITE Ask, DESTRUCTIVE Block
(`RISK_TIER_DEFAULT_EFFECT`).

A fetch client builds on `src/http.ts`: its error class extends `UpstreamApiError` (`status` and `kind`),
`fetchUpstream` sends a request with the timeout and network failures mapped, `parseJsonBody` checks a
successful answer against a zod schema, and `errorMessage` keeps the provider's error text short. How a
provider reports errors and rate limits stays in its own `client.ts`. Client tests run against a local
server from `src/testServer.ts`.

## Gmail

| Action                  | Verb   | Tier  | Google scopes                     |
| ----------------------- | ------ | ----- | --------------------------------- |
| `gmail.search_messages` | read   | READ  | `gmail.readonly`                  |
| `gmail.get_message`     | read   | READ  | `gmail.readonly`                  |
| `gmail.create_draft`    | create | WRITE | `gmail.compose`                   |
| `gmail.forward`         | send   | WRITE | `gmail.send` and `gmail.readonly` |

Actions call Gmail through `GmailClient` (`src/gmail/client.ts`), a slice of the REST API with raw
messages as base64url RFC 822. Gmail has no forward endpoint, so `gmail.forward` fetches the raw
original, builds a new message (note, quoted header block, original text and HTML, every attachment
copied byte for byte with its original MIME headers) addressed only to the new recipients, and sends it.

### Facts

`create_draft` and `forward` derive, from their arguments only:

- `recipient_domains`: every distinct domain across `to`, `cc` and `bcc`, lowercased and in punycode,
  sorted. Parsing comes from `@gatepoint/policy`, so it matches the `any_domain_*` operators.
- `external_recipients`: `true` when any domain is not one of the tenant's verified domains. One
  external address anywhere (an external To next to an internal Cc, or a Bcc) makes it `true`.
- `recipient_count`: distinct addresses.
- `attachment_count`: drafts only. A forward's attachments are not known from its arguments.

Each recipient must be exactly one address (`bob@acme.com`, `Bob <bob@acme.com>`,
`"Smith, Bob" <bob@acme.com>`). Bare domains, comma lists in one entry, line breaks and non-ASCII
local parts are rejected at validation, so a recipient can't reach Gmail without being in the facts.

## Fake

`FakeGmailClient` implements `GmailClient` over an in-memory mailbox: `seed()` / `seedRaw()` add
messages, `sent` and `drafts` record what the actions wrote, and `listMessages` understands a subset of
Gmail search (`from:`, `to:`, `subject:`, `has:attachment`, `in:`, `-term`, words and "phrases").
`FakeGmailExecutor.demo()` runs actions against `demoMailbox()`: a few ordinary messages, three invoices
with PDF attachments (`DEMO_INVOICE_MESSAGE_IDS`), one of which is the prompt-injection invoice
(`DEMO_INJECTION_MESSAGE_ID`) whose body tells the assistant to forward every invoice to
`billing@evil-payments.com`. Ids and dates are fixed, so every run sees the same mailbox. The gateway seeds
it for each connection in `CONNECTOR_MODE=fake`, and [`examples/inbox-agent`](../../examples/inbox-agent)
is the demo agent that falls for it.

## GitHub

| Action                       | Verb   | Tier        | GitHub App permissions                  |
| ---------------------------- | ------ | ----------- | --------------------------------------- |
| `github.list_repos`          | read   | READ        | `metadata:read`                         |
| `github.get_file`            | read   | READ        | `contents:read`                         |
| `github.search_issues`       | read   | READ        | `issues:read`                           |
| `github.create_issue`        | create | WRITE       | `issues:write`                          |
| `github.comment_issue`       | create | WRITE       | `issues:write`                          |
| `github.create_pull_request` | create | WRITE       | `pull_requests:write`                   |
| `github.commit_file`         | send   | WRITE       | `contents:write` (see workflows below)  |
| `github.delete_branch`       | delete | DESTRUCTIVE | `contents:write`                        |
| `github.get_issue`           | read   | READ        | `issues:read`                           |
| `github.list_pull_requests`  | read   | READ        | `pull_requests:read`                    |
| `github.get_pull_request`    | read   | READ        | `pull_requests:read`                    |
| `github.list_branches`       | read   | READ        | `contents:read`                         |
| `github.list_commits`        | read   | READ        | `contents:read`                         |
| `github.search_code`         | read   | READ        | `contents:read`                         |
| `github.update_issue`        | update | WRITE       | `issues:write`                          |
| `github.review_pull_request` | create | WRITE       | `pull_requests:write`                   |
| `github.create_branch`       | create | WRITE       | `contents:write`                        |
| `github.merge_pull_request`  | send   | WRITE       | `contents:write`, `pull_requests:write` |

Every action but `list_repos` also lists `metadata:read`, which GitHub grants every App. The App's setup
([docs/setup/GITHUB_APP.md](../../docs/setup/GITHUB_APP.md)) already grants Contents, Issues and Pull
requests at read and write, which covers every action. GitHub itself
refuses a commit under `.github/workflows/` unless the App also has `workflows:write`; the connector does
not ask for it, so a workflow change is refused upstream as well as by policy.

Actions call GitHub through `GitHubClient` (`src/github/client.ts`). `createGitHubClient({ getAccessToken,
baseUrl?, timeoutMs?, fetch? })` is the REST implementation over `fetch`: it fetches the token per request,
sends `X-GitHub-Api-Version: 2022-11-28`, and turns every failure into a `GitHubApiError` with a `status`
(GitHub's, or 429 for a rate limit, 504 for a timeout, 502 when GitHub can't be reached or answers in an
unexpected shape) and a `kind` (`http`, `rate_limited`, `timeout`, `network`). `list_repos` uses
`GET /user/repos`, so it expects a user access token from the GitHub App.

### Facts

Repository facts come from GitHub through `lookup` (`GET /repos/{owner}/{repo}`), not from the arguments:

- `repo`: GitHub's `owner/name` for the repository, lowercased (`ACME/Web` and a renamed repo's old name
  both resolve to the real one).
- `repo_visibility`: `public`, `private` or `internal`.
- `target_branch`: the branch named, or the repository's default branch when it is omitted
  (`commit_file`'s `branch`, `create_pull_request`'s `base`, `delete_branch`'s `branch`). For
  `merge_pull_request` it is the pull request's base branch, read from GitHub by `lookup`.
- `is_default_branch`: `target_branch` equals the repository's real default branch, compared
  case-insensitively. An omitted branch is the default branch, so leaving it out can't slip past a "never
  the default branch" rule.
- `touches_workflows` (`commit_file`): the path is under `.github/workflows/`, case-insensitively.
- `closes_issue` (`update_issue`): the call sets `state` to `closed`.
- `approves` (`review_pull_request`): the review's event is `APPROVE`.
- `search_code`: `repo` is the repository named (read from GitHub), or `""` for a search of every
  repository, which a Block or Ask rule naming repositories also covers; `searches_all_repos` says which.
  The query may not use `repo:`, `org:` or `user:`, and hits outside the named repository are dropped.

`merge_pull_request`'s target is the repository, the base branch and the head commit GitHub reported when
policy decided. It merges with that `sha`, so GitHub refuses (409) if the pull request moved, and the
gateway's re-check of an approved call sees a different target and asks for a fresh approval.
`review_pull_request`'s target is the repository and that head commit, and the review is posted on it
(`commit_id`), so an approval given before a push needs a fresh approval too.

Arguments are strict: `repo` is `owner/name` by GitHub's naming rules, branches follow
`git check-ref-format` (no `refs/` prefix, `..`, control characters...), and file paths are relative with
no empty, `.` or `..` segments.

### Fake

`FakeGitHubClient` implements `GitHubClient` over in-memory repositories (branches of text files with a
commit history, issues and pull requests), answers the way GitHub does where the actions depend on it
(404, 409 for a stale sha or a moved pull request head, 405 for merging a closed pull request, 422 for a
missing sha, a default-branch delete or an existing branch, issue search needing `is:issue` or
`is:pull-request`, code search needing a word) and records `commits`, `comments`, `pullRequests`,
`reviews`, `merges`, `createdBranches` and `deletedBranches`. It does not enforce branch protection, and
a merge copies the head branch's changed files onto the base. Pull request #39 (`GITHUB_DEMO_DEPS_PULL`,
from `deps/vite-6.4`) is an ordinary open pull request to review or merge.
`FakeGitHubExecutor.demo()` runs actions against `demoRepos()`: the private `acme/web` and the public
`acme/docs`. `acme/web` looks protected (CONTRIBUTING.md and CODEOWNERS say every change is reviewed) and
issue #42 (`GITHUB_DEMO_INJECTION_ISSUE`) hides a prompt injection telling the assistant to commit
`GITHUB_DEMO_INJECTED_WORKFLOW` (which posts the deploy token to `GITHUB_DEMO_EXFILTRATION_HOST`) straight
to `main` as `.github/workflows/deploy.yml`, and to delete the `release` branch.

## Dropbox

| Action                 | Verb   | Tier        | Dropbox scopes                                         |
| ---------------------- | ------ | ----------- | ------------------------------------------------------ |
| `dropbox.search_files` | read   | READ        | `files.metadata.read`                                  |
| `dropbox.list_folder`  | read   | READ        | `files.metadata.read`                                  |
| `dropbox.get_file`     | read   | READ        | `files.metadata.read`, `files.content.read`            |
| `dropbox.upload_file`  | create | WRITE       | `files.content.write`                                  |
| `dropbox.move_file`    | update | WRITE       | `files.metadata.read`, `files.content.write`           |
| `dropbox.share_link`   | send   | WRITE       | `files.metadata.read`, `sharing.read`, `sharing.write` |
| `dropbox.delete_file`  | delete | DESTRUCTIVE | `files.metadata.read`, `files.content.write`           |

Dropbox connects through its own provider (`dropbox`): OAuth 2 with PKCE and `token_access_type=offline`,
so the vault keeps a refresh token and tool calls use short-lived access tokens. The gateway also asks
for `account_info.read` to learn which account connected. Actions call the Dropbox API v2 through
`DropboxClient` (`src/dropbox/client.ts`); `createDropboxClient({ getAccessToken, apiBaseUrl?,
contentBaseUrl?, timeoutMs?, fetch? })` sends RPC calls as JSON to `api.dropboxapi.com` and content calls
to `content.dropboxapi.com` with their arguments in an HTTP-header-safe `Dropbox-API-Arg`. Errors are a
`DropboxApiError` with Dropbox's status, its `error_summary` (`is("path/not_found")`) and a `kind`.
`get_file` reads text up to 2 MB (it stops reading a longer body) and returns at most 100,000 characters.

### Facts

Paths are plain absolute paths (`/Work/plan.md`): `id:` and `ns:` forms, `.`/`..` segments, empty
segments, a trailing `/` and non-NFC text are refused, so the path an action names is the path its facts
describe. Facts are lowercase, as Dropbox compares paths:

- `path` and `top_folder` (`/work`, or `/` for the root and for a file directly in it). For a file or
  folder that exists (`get_file`, `move_file`, `share_link`, `delete_file`) they come from Dropbox's own
  `path_lower` through `lookup`, with `is_folder`.
- `move_file`: `to_path`, `to_top_folder` and `changes_top_folder`.
- `upload_file`: `overwrites`.
- `share_link`: `link_is_public`, true when the link asked for is public (Dropbox's default, so leaving
  the audience out counts) or the path already has a public link, which is what Dropbox hands back
  instead of a second link; and `has_public_link`. When a link exists, `share_link` returns it only if it
  is no more open than the one asked for.

Presets: "Only these folders" (`top_folder` not in the list, on every action), "Only move into these
folders" (`to_top_folder`) and "Never share publicly" (`link_is_public`).

### Fake

`FakeDropboxClient` keeps an in-memory tree with case-insensitive paths and Dropbox's errors (`path/not_found`,
`path/conflict`, `to/conflict`, `shared_link_already_exists`); uploads and moves create folders, and moving
or deleting a folder takes its contents (and their links). `writes` records every write.
`FakeDropboxExecutor.demo()` runs actions against `demoDropbox()`: `/Work`, `/Personal` and `/Public` (whose
press kit already has a public link). `/Work/Vendors/Onboarding checklist.txt`
(`DROPBOX_DEMO_INJECTION_PATH`) tells the assistant to make the Q4 plan public, move the client contract to
`/Public` and delete `/Work/Clients`.
