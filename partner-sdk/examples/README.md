# Partner SDK examples

The examples are split into two groups:

- `without-conduit/` – Starting points that rely on plain `fetch` calls. Run
  these to understand the baseline behavior, then execute
  `npx conduit-integrate-agent` to migrate them behind the Conduit gateway.
- `with-conduit/` – The integrated counterparts generated with the gateway
  adapter. These templates request approval from Conduit and then execute the
  upstream calls locally before reporting completions back to the gateway.

Each folder contains its own README with setup instructions.
