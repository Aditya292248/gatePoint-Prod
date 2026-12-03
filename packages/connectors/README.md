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
| `fake`             | A fresh in-process client seeded with demo data (CONNECTOR_MODE=fake, tests, conformance).         |
| `client`           | `{ create, errorKind }`: the real client, given tokens by the gateway (see "Adding a connector").  |
| `untrustedContent` | What the tools return that other people wrote ("emails"), for the MCP instructions.                |

The connect route returns to the web app with `?connected=<id>` or `?error=<code>&connector=<id>`. Without
`connect`, the Connections panel says connecting isn't available yet. The gateway reports whether the
provider is set up (`connect.available`: for `google`, a Google OAuth client and a vault key).

On Connections, "Agents can" lists the action titles whose `scopes` the account granted. Approvals word
what approving does from the action's `title`.

## Adding a connector

1. **Package.** Write `src/<connector>/` with its actions, client, fake and seed, and export it from
   `src/index.ts` with one `export * from "./<connector>/index.js";` line. Every export name must be
   unique across connectors (prefix them: `notionConnector`, `FakeNotionClient`, ...). That line is
   enough for `src/conformance.test.ts` to check it: unique ids with the `<connector>.` prefix, a valid
   verb and risk tier, declared scopes, a strict `type: object` MCP input schema, the facts `derive`
   returns matching the declared ones, `derive` throwing without `ctx.upstream` for an action with a
   `lookup`, and every action's `example` running end to end against `manifest.fake()`.
2. **Manifest.** Besides `id`, `name`, `actions`, `description` and `verbLabels`, give it `icon`,
   `untrustedContent`, `fake` and, for the gateway to call the real API, `client`:
   `{ create: ({ getAccessToken }) => createXClient({ getAccessToken }), errorKind: apiErrorKind(XApiError) }`.
   The gateway refreshes the token and retries a request once after a 401 (`errorKind` says
   `"unauthorized"`). `connect: { provider, path }` names the provider's connection; connectors of one
   provider share it (Gmail, Calendar and Drive all use `"google"`).
3. **Wire it.** Add the manifest to `CONNECTORS` in `src/connectors.ts`. The gateway registers it from the
   manifest alone: MCP tools, policy, approvals, the Activity page, consent, onboarding, the rule grid and
   the Connections page all read it from there. Nothing in the gateway or the web app names it.
4. **Provider** (only for a new one). Add it to `CONNECT_PROVIDERS` and, in the gateway, write its
   `createOAuth2Provider` definition and one `CONNECT_PROVIDER_REGISTRY` entry (`gateway/src/connections/`).

Scopes: a connection serves an action when its granted scopes cover the action's (`grantsAction`):
the same scope, `X` for `X.readonly`, or a higher GitHub permission level. Defaults: a connector with no
condition presets starts with read Allow, create/update/send Ask and delete Block for every agent
(`VERB_DEFAULT_EFFECT`); one with presets starts from its risk tiers (`RISK_TIER_DEFAULT_EFFECT`).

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

| Action                       | Verb   | Tier        | GitHub App permissions                 |
| ---------------------------- | ------ | ----------- | -------------------------------------- |
| `github.list_repos`          | read   | READ        | `metadata:read`                        |
| `github.get_file`            | read   | READ        | `contents:read`                        |
| `github.search_issues`       | read   | READ        | `issues:read`                          |
| `github.create_issue`        | create | WRITE       | `issues:write`                         |
| `github.comment_issue`       | create | WRITE       | `issues:write`                         |
| `github.create_pull_request` | create | WRITE       | `pull_requests:write`                  |
| `github.commit_file`         | send   | WRITE       | `contents:write` (see workflows below) |
| `github.delete_branch`       | delete | DESTRUCTIVE | `contents:write`                       |

Every action but `list_repos` also lists `metadata:read`, which GitHub grants every App. GitHub itself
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
  (`commit_file`'s `branch`, `create_pull_request`'s `base`, `delete_branch`'s `branch`).
- `is_default_branch`: `target_branch` equals the repository's real default branch, compared
  case-insensitively. An omitted branch is the default branch, so leaving it out can't slip past a "never
  the default branch" rule.
- `touches_workflows` (`commit_file`): the path is under `.github/workflows/`, case-insensitively.

Arguments are strict: `repo` is `owner/name` by GitHub's naming rules, branches follow
`git check-ref-format` (no `refs/` prefix, `..`, control characters...), and file paths are relative with
no empty, `.` or `..` segments.

### Fake

`FakeGitHubClient` implements `GitHubClient` over in-memory repositories (branches of text files and
issues), answers the way GitHub does where the actions depend on it (404, 409 for a stale sha, 422 for a
missing sha or a default-branch delete, search needing `is:issue` or `is:pull-request`) and records
`commits`, `comments`, `pullRequests` and `deletedBranches`. It does not enforce branch protection.
`FakeGitHubExecutor.demo()` runs actions against `demoRepos()`: the private `acme/web` and the public
`acme/docs`. `acme/web` looks protected (CONTRIBUTING.md and CODEOWNERS say every change is reviewed) and
issue #42 (`GITHUB_DEMO_INJECTION_ISSUE`) hides a prompt injection telling the assistant to commit
`GITHUB_DEMO_INJECTED_WORKFLOW` (which posts the deploy token to `GITHUB_DEMO_EXFILTRATION_HOST`) straight
to `main` as `.github/workflows/deploy.yml`, and to delete the `release` branch.
