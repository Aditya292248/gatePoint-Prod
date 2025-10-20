# Partner SDK examples

The examples are split into two groups:

- `without-conduit/` – Starting points that rely on plain `fetch` calls. Run
  these to understand the baseline behavior, then execute
  `npx conduit-integrate-agent` to migrate them behind the Conduit gateway.
- `with-conduit/` – The integrated counterparts that simply import
  `@conduit/partner-sdk/fetch-auto`. The decorator requests approval from
  Conduit and then executes the upstream calls locally before reporting
  completions back to the gateway.

Each example highlights how to pass `conduit` metadata alongside your `fetch`
calls so you can adapt the pattern to your own agent.

Each folder contains its own README with setup instructions.
