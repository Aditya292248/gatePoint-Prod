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

- `scope`: the tenant, `agent_id` and `tool_id` (`*` for any) and `surface` (`legacy`, the default,
  or `connector`) the policy applies to.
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

`evaluatePolicies(policies, context)` decides one call. The context names the tenant, agent, tool,
`surface` and `phase`:

1. **Applicable policies.** Only policies for the call's tenant, agent (or `*`) and tool (or `*`) take
   part, and only those whose `scope.surface` equals the call's `surface`. `surface` is `legacy`
   (the default; `/v1/call` evaluates with it) or `connector` (grid policies for connector actions),
   so a legacy policy never affects a connector action and the other way round. No applicable
   policy means `deny`.
2. **Fail closed.** If any policy for the tenant, agent and tool failed validation, the result is
   `deny` (`policy_invalid:<id>`), whatever the surface, since an invalid document's surface can't be
   read. A rule whose regex or jsonpath breaks at run time also denies.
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
  at `/v1/call/complete`, and a `deny` default used to fail the response; now only response rules count.
- **Surfaces.** Policies carry `scope.surface` (default `legacy`), and the caller passes the call's
  surface. Existing policies are all `legacy`, which is what `/v1/call` evaluates.
- **New operators** `any_domain_in` / `any_domain_not_in` (above). Existing operators are unchanged.
- Unchanged: invalid policies, regexes and jsonpaths deny; no applicable policy denies.

`src/composition.test.ts` and `src/domains.test.ts` pin this behavior.

## Scripts

`pnpm --filter @gatepoint/policy build | typecheck | test | lint`. The gateway imports the built
`dist/`, so Turbo builds this package before the gateway's build, typecheck and test.
