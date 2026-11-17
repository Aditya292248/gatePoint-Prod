# @gatepoint/policy

The Gatepoint policy engine: the policy document format (a small JSON DSL), its validation, and the
code that turns a set of policies plus one tool call into a decision. Private workspace package; the
gateway is its only consumer.

It has no database or HTTP code. `zod` is a peer dependency: the package uses the consumer's copy, so
`instanceof ZodError` checks in the gateway see the errors its schemas throw. The gateway loads policy rows with Prisma
(`gateway/src/policies/load.ts`) and passes them to `toLoadedPolicies`. A lint rule and
`src/boundary.test.ts` keep Prisma, Express and gateway imports out of this package.

## The DSL

A policy document is validated by `policyDocumentSchema` (zod, `src/types.ts`):

```json
{
  "policy_id": "payments-guard",
  "schema_version": "1",
  "name": "Payments guard",
  "scope": { "tenant_id": "t-1", "agent_id": "*", "tool_id": "*" },
  "default_effect": "allow",
  "rules": [
    {
      "id": "big-transfers",
      "phase": "request",
      "match": [{ "jsonpath": "$.amount", "operator": "greater_than", "value": 1000 }],
      "effect": "require_approval",
      "reason": "Transfers over 1000 need a human"
    }
  ]
}
```

- `scope`: the tenant, `agent_id` and `tool_id` (`*` for any) the policy applies to. Every policy
  governs connector actions. A `surface` key left over from older documents is ignored.
- `default_effect`: `allow`, `deny` or `require_approval`, used for a request when no rule matches and
  this is the most specific applicable policy (see Evaluation).
- A rule matches when **all** of its `match` conditions are true. Each condition reads values from
  the call payload with a `jsonpath` and compares them with an `operator` (`equals`, `in`, `regex`,
  `greater_than`, `hostname_in`, `any_domain_not_in`, ... see `policyRuleOperatorSchema`).
- `effect`: `allow`, `deny`, `require_approval`, or `redact` (response phase only; lists the
  `redactions` to apply to the result).
- `phase`: `request` (before the tool runs), `response` (on its result) or `both`.
- Validation rejects regexes that do not compile and jsonpaths that are not simple paths
  (`$.a.b`, `$.a[0]`, `$.a[*]`, `$['key']`). Filter and script expressions are never evaluated.

## Evaluation

`toLoadedPolicies(rows)` parses stored rows and sorts them most specific first: agent-scoped before
tenant-wide, tool-scoped before any-tool, then higher version first.

`evaluatePolicies(policies, context)` decides one call. The context names the tenant, agent, tool
and `phase`:

1. **Applicable policies.** Only policies for the call's tenant, agent (or `*`) and tool (or `*`) take
   part. No applicable policy means `deny`.
2. **Fail closed.** If any policy for the tenant, agent and tool failed validation, the result is
   `deny` (`policy_invalid:<id>`). A rule whose regex or jsonpath breaks at run time also denies.
3. **Matched rules combine across all applicable policies**, broad ones included, by severity:
   `deny` beats `require_approval` beats `allow`. The first `deny` stops evaluation. A matching `redact`
   rule adds its redactions but does not decide the effect.
4. **If no rule decided** (request phase), the `default_effect` comes from the **single most specific**
   applicable policy only: agent+tool > agent+`*` > `*`+tool > `*`+`*`, then the higher version, then
   the stricter default. Other policies' defaults are ignored.
5. **Defaults apply to requests only.** In the `response` phase only matched rules count; with none,
   the response passes (with any redactions).

`applyRedactionsToPayload` applies the collected redactions to a payload in place.

### Recipient domains

`any_domain_in` and `any_domain_not_in` take a `values` list of domains (`acme.com`, `@acme.com` or an
address such as `someone@acme.com`) and match when **any** recipient's domain is in, or not in, the
list. Point the jsonpath at the field itself (`$.to`) or at several fields at once (`$.recipients.*`);
arrays are flattened. Each recipient may be a bare domain, an address, a display-name address
(`"Bob" <bob@acme.com>`) or a comma-separated header list. Domains are lowercased and converted to
punycode, so `bücher.de` and `xn--bcher-kva.de` are equal. Empty strings are ignored. A recipient that
isn't a clean domain (or isn't a string) never counts as "in" the list, so `any_domain_not_in` treats
it as outside. Matching is exact: `mail.acme.com` is not `acme.com`.

`in` and `not_in` are unchanged: they compare each jsonpath result as a whole, so on an array field
they compare the whole array, and `not_in` with `[*]` needs every element to be outside the list.
Use the `any_domain_*` operators for recipient fields.

## Behavior change (M2-5)

Policies used to combine differently. Every policy's `deny` or `require_approval` default counted
like a matched rule, and specificity only picked which `allow` default to fall back on. Now:

- **A specific policy's default overrides a broad one.** "All agents: Block" plus "this agent: Allow"
  used to deny; it now allows. "All agents: Allow" plus "this agent: Ask" still asks.
- **Matched rules still apply from every policy.** A broad policy's matching `deny` rule still beats a
  specific `allow` default. Likewise, a matching `allow` rule now decides even next to a broad Block
  default (before, that default denied).
- **Defaults no longer fire in the response phase.** A `require_approval` default used to ask again
  after the call ran, and a `deny` default used to fail the response; now only response rules count.
- **New operators** `any_domain_in` / `any_domain_not_in` (above). Existing operators are unchanged.
- Unchanged: invalid policies, regexes and jsonpaths deny; no applicable policy denies.

`src/composition.test.ts` and `src/domains.test.ts` pin this behavior.

## Behavior change (no more surfaces)

M2-5 split policies into `legacy` ones (for the advisory `/v1/call` endpoint) and `connector` ones
through `scope.surface`. `/v1/call` is gone, so the field, the context's `surface` and the filter are
removed: every policy applies to connector actions. A document that still has `scope.surface` parses
as before, with the key dropped. In the gateway:

- The migration `remove_advisory_call_path` disables enabled policies that were not `connector` ones,
  so a policy written for `/v1/call` doesn't start to govern Gmail. A row with no `scope` object stays
  enabled and keeps denying (run `validate-policies` to find it).
- Policies created or updated in the dashboard, including from the Create Guardrail page and its
  generator, now govern Gmail. Their `tool_id` must be `*` or a connector action id such as
  `gmail.forward`; anything else is refused with `400 unknown_tool`.

## Permission grid

`src/grid.ts` (also importable as `@gatepoint/policy/grid`, without the engine) holds the grid's
data types: `gridEffectSchema` (`ALLOW`, `ASK`, `BLOCK`) and `gridConditionSchema`, one condition row
of a cell:

```json
{ "field": "derived.external_recipients", "operator": "equals", "value": true, "effect": "ASK" }
```

- `field` is `args.<argument>` (a top-level argument of the action; the gateway checks the name) or
  `derived.<fact>` (a fact the gateway derives from the arguments).
- `operator` is a subset of the DSL's: no `regex`, `hostname_in` or length checks. List operators
  (`in`, `not_in`, `contains_any`, `any_domain_*`) take a non-empty array; `exists` / `not_exists`
  take no value; comparisons take a number.

The rules API is stricter than the schema: a row must test one of the action's condition fields
(`conditionFields` in `@gatepoint/connectors`: its declared facts and the arguments it offers), and
fit that field's kind (`GRID_KIND_OPERATORS`, checked by `gridConditionKindProblem`):

| Kind      | Operators                                                                            | Value                      |
| --------- | ------------------------------------------------------------------------------------ | -------------------------- |
| `boolean` | `equals`                                                                             | `true` or `false`          |
| `number`  | `greater_than`, `greater_than_or_equal`, `less_than`, `less_than_or_equal`, `equals` | a number, 0 or more        |
| `text`    | `contains`, `contains_any`, `equals`, `prefix`, `suffix`                             | non-empty text (or a list) |
| `domains` | `any_domain_not_in`, `any_domain_in`                                                 | domains or addresses       |

These are exactly the rows the Permissions page's condition builder makes, so every saved row can
be shown in words and edited again. Text comparisons are case-sensitive, as in the engine.

The gateway compiles each cell into one policy document (`gateway/src/policies/compileGrid.ts`):
`grid:<agentKey>:<actionId>`, the cell's effect as `default_effect` and each condition as a
request-phase rule. Evaluation (above) makes an agent's own cell override the `*` row's effect while
the conditions of both still apply.

## Scripts

`pnpm --filter @gatepoint/policy build | typecheck | test | lint`. The gateway imports the built
`dist/`, so Turbo builds this package before the gateway's build, typecheck and test.
