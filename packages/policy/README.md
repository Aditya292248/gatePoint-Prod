# @gatepoint/policy

The Gatepoint policy engine: the policy document format (a small JSON DSL), its validation, and the
code that turns a set of policies plus one tool call into a decision. Private workspace package, used
by the gateway and `@gatepoint/connectors`.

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
person-scoped before everyone, tool-scoped before any-tool, then higher version first. A row's
`userId` (the person it applies to, on any of their agents) and `layer` (`ADMIN` or `SELF`) come from
the row's columns, never from the document.

`evaluatePolicies(policies, context)` decides one call. The context names the tenant, agent, the
person the agent acts for (`userId`, optional), tool and `phase`:

1. **Applicable policies.** Only policies for the call's tenant, agent (or `*`), person (or everyone)
   and tool (or `*`) take part. A person-scoped policy never applies to a call without a `userId`.
2. **Two layers.** The admin layer (`layer: "admin"`) and the person's own self layer
   (`layer: "self"`) are evaluated separately, each by steps 3 to 6. No admin policy means `deny`; no
   self policy means the self layer restricts nothing. **The stricter of the two layers decides**; on
   a tie the admin layer does. So a self policy can make a call stricter but never looser, whatever it
   says, including one stored before an admin tightened the admin layer. `decision.layer` says which
   layer's policy decided: `default` (everyone), `person`, `agent` or `self`.
3. **Fail closed.** If any policy of the layer for the tenant, agent and tool failed validation, the result is
   `deny` (`policy_invalid:<id>`). A rule whose regex or jsonpath breaks at run time also denies.
4. **Matched rules combine across all of the layer's applicable policies**, broad ones included, by severity:
   `deny` beats `require_approval` beats `allow`. The first `deny` stops evaluation. A matching `redact`
   rule adds its redactions but does not decide the effect.
5. **If no rule decided** (request phase), the `default_effect` comes from the layer's **single most
   specific** applicable policy only: agent > person > everyone, then tool > `*`, then the higher
   version, then the stricter default. Other policies' defaults are ignored.
6. **Defaults apply to requests only.** In the `response` phase only matched rules count; with none,
   the response passes (with any redactions).

`summarizeRequestPolicies` combines the two layers the same way (stricter default wins; hard-blocked
when either layer blocks everything). `applyRedactionsToPayload` applies the collected redactions to
a payload in place.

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

## How policies combine

- **A specific policy's default overrides a broad one.** "All agents: Block" plus "this agent: Allow"
  allows; "All agents: Allow" plus "this agent: Ask" asks.
- **Matched rules apply from every policy.** A broad policy's matching `deny` rule beats a specific
  `allow` default, and a matching `allow` rule decides even next to a broad Block default.
- **Defaults do not fire in the response phase**; only response rules count there.
- Invalid policies, regexes and jsonpaths deny; no applicable policy denies.
- A document that still has the removed `scope.surface` key parses, with the key dropped.

`src/composition.test.ts` and `src/domains.test.ts` pin this behavior.

## Permission grid

`src/grid.ts` holds the grid's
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
| `text`    | `contains`, `contains_any`, `equals`, `prefix`, `suffix`, `in`, `not_in`             | non-empty text (or a list) |
| `domains` | `any_domain_not_in`, `any_domain_in`                                                 | domains or addresses       |

These are exactly the rows the Permissions page's condition builder makes, so every saved row can
be shown in words and edited again. Text comparisons are case-sensitive, as in the engine.

The gateway compiles each cell into one policy document (`gateway/src/policies/compileGrid.ts`):
`grid:<agentKey>:<actionId>`, the cell's effect as `default_effect` and each condition as a
request-phase rule. Evaluation (above) makes an agent's own cell override the `*` row's effect while
the conditions of both still apply. A person row compiles to `person:<userId>:<actionId>` (admin
layer, scoped to that person) and a person's own setting to `self:<userId>:<actionId>` (self layer).

## Scripts

`pnpm --filter @gatepoint/policy build | typecheck | test | lint`. The gateway imports the built
`dist/`, so Turbo builds this package before the gateway's build, typecheck and test.
