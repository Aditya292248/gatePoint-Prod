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
| `scopes`      | Upstream OAuth scopes the action needs.                                                           |
| `derive`      | Validated args + tenant settings → facts. Pure: no upstream calls.                                |
| `execute`     | Calls the upstream service through the connector's client interface.                              |

`runAction` validates, derives and executes with no policy step, for tests and the fake.

## Connectors and the dashboard

A connector (`ConnectorManifest`) lists its actions and describes itself to the web dashboard, which
reads everything per connector from `GET /v1/dashboard/rules` (`connectors[]`, and each action's
`scopes`). A new connector needs no web UI change:

| Field         | Dashboard use                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `id`, `name`  | Its Connections panel and its column group in Permissions.                                         |
| `description` | One sentence on what connecting an account lets agents do (an empty Connections panel).            |
| `verbLabels`  | Permission column names per verb, e.g. `{ read: "Read email" }`; others keep "Read", "Create"...   |
| `connect`     | `{ provider, path }`: the gateway route that starts "Connect account". Omit it until there is one. |

The connect route returns to the web app with `?connected=<id>` or `?error=<code>&connector=<id>`. Without
`connect`, the Connections panel says connecting isn't available yet. The gateway reports whether the
provider is set up (`connect.available`: for `google`, a Google OAuth client and a vault key).

On Connections, "Agents can" lists the action titles whose `scopes` the account granted. Approvals word
what approving does from the action's `title`.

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
