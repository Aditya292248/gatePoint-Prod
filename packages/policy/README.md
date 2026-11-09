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

- `default_effect`: `allow`, `deny` or `require_approval`, used when no rule in the policy matches.
- A rule matches when **all** of its `match` conditions are true. Each condition reads values from
  the call payload with a `jsonpath` and compares them with an `operator` (`equals`, `in`, `regex`,
  `greater_than`, `hostname_in`, ... see `policyRuleOperatorSchema`).
- `effect`: `allow`, `deny`, `require_approval`, or `redact` (response phase only; lists the
  `redactions` to apply to the result).
- `phase`: `request` (before the tool runs), `response` (on its result) or `both`.
- Validation rejects regexes that do not compile and jsonpaths that are not simple paths
  (`$.a.b`, `$.a[0]`, `$.a[*]`, `$['key']`). Filter and script expressions are never evaluated.

## Evaluation

`toLoadedPolicies(rows)` parses stored rows and sorts them most specific first: agent-scoped before
tenant-wide, tool-scoped before any-tool, then higher version first.

`evaluatePolicies(policies, context)` then walks them in that order:

1. **Fail closed.** If any loaded policy failed validation, the result is `deny`
   (`policy_invalid:<id>`). A rule whose regex or jsonpath breaks at run time also denies.
2. Matching rules are combined by severity: `deny` beats `require_approval` beats `allow`. The first
   `deny` stops evaluation. A matching `redact` rule adds its redactions without setting an
   effect, but it still counts as a match for its policy (see step 3).
3. A policy with no matching rule (`redact` rules included) contributes its `default_effect`. A `deny` or `require_approval`
   default counts like a rule; an `allow` default is only used if nothing else decided.
4. If nothing decided, the most specific `allow` default applies. With no such policy (or no
   policies at all) the result is `deny`.

`applyRedactionsToPayload` applies the collected redactions to a payload in place.

## Planned change

M2-5 changes how policies combine, so that a click-based permission grid in the dashboard can compile
to this DSL. Until then the rules above describe the current behavior, and `src/engine.test.ts` pins it.

## Scripts

`pnpm --filter @gatepoint/policy build | typecheck | test | lint`. The gateway imports the built
`dist/`, so Turbo builds this package before the gateway's build, typecheck and test.
