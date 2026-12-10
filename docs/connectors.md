# Writing a connector

A connector is a package folder in `packages/connectors/src/<connector>/` plus one line in a list.
The gateway, the MCP tool list, the permission grid, approvals, the Activity page, consent and the
web app read everything else from its manifest. Gmail, GitHub and Google Calendar are the worked
examples; copy whichever is closest.

## Files

| File                 | What it holds                                                                                                                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client.ts`          | The client interface the actions call, its REST implementation (`createXClient({ getAccessToken })`), the scopes as constants, and one error class with `status` and `kind` (`"http" \| "rate_limited" \| "timeout" \| "network"`). |
| `actions.ts`         | One `defineAction` per tool (see "Declarations").                                                                                                                                                                                   |
| `wording.ts`         | How reviewers read each action (`ActionWording`).                                                                                                                                                                                   |
| `fake.ts`, `seed.ts` | An in-memory client that behaves like the real one, and demo data for it.                                                                                                                                                           |
| `manifest.ts`        | The `ConnectorManifest`.                                                                                                                                                                                                            |
| `index.ts`           | The folder's exports. Prefix every name with the connector (`FakeNotionClient`, `NOTION_SCOPES`).                                                                                                                                   |
| `*.test.ts`          | The connector's own behaviour: client requests, derived facts, the fake, negative cases.                                                                                                                                            |

Then, outside the folder:

1. `packages/connectors/src/index.ts`: `export * from "./<connector>/index.js";`. This alone puts it
   under the conformance suite.
2. `packages/connectors/src/connectors.ts`: add the manifest to `CONNECTORS`. This wires it into the
   gateway. Leave it out to ship a package-only PR first.
3. A new provider only (not needed for another Google connector): add it to `CONNECT_PROVIDERS`
   (`types.ts`), write a `createOAuth2Provider` definition in `gateway/src/connections/<provider>.ts`,
   add `<provider>: oauth2Entry(...)` to `CONNECT_PROVIDER_REGISTRY` (`connections/providers.ts`), and
   parse its client settings in `gateway/src/config.ts`. Its `/v1/connections/<provider>/start` and
   `/callback` routes register themselves.

## Declarations

Each action (`ActionDefinition`):

- `id` `"<connector>.<action>"` (stable: rules and audit entries keep it), `verb` (`read`, `create`,
  `update`, `send`, `delete`: the grid column), `riskTier` (`READ`, `WRITE`, `DESTRUCTIVE`: the default
  rule, Allow / Ask / Block), `annotations` matching them.
- `args`: a strict zod object. `result`: what `execute` returns.
- `scopes`: what the provider must have granted. A connection serves the action when its scopes cover
  these (`X` covers `X.readonly`; a GitHub `write` covers `read`).
- `facts` and `derive`: what policy keys on, computed by the gateway, never stated by the agent. When a
  fact depends on upstream state, read it in `lookup` and have `derive` throw without `ctx.upstream`.
  Give a fact `askReason` ("because it changes a GitHub Actions workflow") so a reviewer is told why
  a rule asked.
- A fact that changes as time passes on its own (Calendar's "hours until it starts") declares
  `countsDownEveryMs`. An approved call is re-read before it runs. That fact may drift by exactly the
  time that passed; any other changed fact means something changed upstream, and the call needs a fresh
  approval (`facts_changed`).
- `target`, when the args leave part of what is acted on to upstream state (an omitted branch).
- `presets`: optional named condition rows for the builder.
- `defaultCell`: optional, for an action whose risk depends on its facts (Supabase's `run_query`, a
  SELECT or a DROP TABLE): the All agents cell every workspace is seeded with, as an effect plus
  condition rows. The rows are ordinary grid rows an admin can change; the conformance suite checks
  they fit the action's fields. Without it, the cell is the risk tier's effect with no rows.
- `example`: arguments that run against the fake.
- `wording`: `summary(args, target)` for the approval card, `preview(facts)` for the rule preview,
  `flags(facts)` for warnings, `phrase`/`noun`/`quotedArg` for the Activity page. Pass every agent
  value through `displayText`/`quotedText`. Never put a message body, note, file contents or a token
  into any of them.

The manifest: `id`, `name`, `description`, `verbLabels`, `icon`, `untrustedContent`,
`connect: { provider, path }`, `fake()`, and `client: { create, errorKind: apiErrorKind(XApiError) }`.
The gateway gives `create` an access-token getter, and the provider's `settings` from its
configuration when the registry entry has `clientSettings` (Supabase's API address and result
limits); `fake(settings)` gets the same. It refreshes the token and retries a request once
after a 401.

## Tests

The suites below run for every connector:

- `packages/connectors/src/conformance.test.ts`, from the `export *` line. It checks:
  - ids and prefixes, verbs and tiers, scopes, strict `type: object` input schemas;
  - declared facts match what `derive` returns, and lookups fail closed;
  - every `example` runs on the fake, and wording never shows body-like args;
  - no export name clashes with another connector.
- `gateway/src/pipeline/connectorContract.db.test.ts`: add a fixture. It runs the connector through
  the real pipeline with a probe that counts provider calls, and checks:
  - discovery with partial scopes;
  - a direct call to a hidden tool is refused without a provider call;
  - an unconditional Block makes zero provider calls;
  - each connection's and tenant's upstream state stays apart;
  - error mapping.

  When the connector has lookups, the fixture's `lookup` and `targetChange` cases also check that facts
  come from upstream and that an approval is voided when the target changes while it waits.

Write the connector's own tests next to it:

- requests the client sends, and how it reads errors;
- facts for the interesting inputs, including at least one negative case that a rule must catch;
- the fake's rules.

A connector added to a mocked registry (see `pipeline/connectorKit.db.test.ts`) can be tested end to
end before it is listed in `CONNECTORS`.
