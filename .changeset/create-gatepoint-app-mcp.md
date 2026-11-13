---
"create-gatepoint-app": minor
---

Rewrite `create-gatepoint-app` for the MCP-first flow. It now writes a `.mcp.json` (streamable HTTP, `<url>/mcp`), `.cursor/mcp.json` for Cursor, and a `.gitignore` that ignores `.env*` (except `.env.example`) and `*.ed25519`, and prints the `claude mcp add --transport http gatepoint <url>/mcp` command plus a header-token variant that reads the token from an environment variable. It takes `--url`, `--client`, `--auth`, `--token-env`, `--force` and `--yes`, refuses non-https gateway URLs except localhost, and never overwrites existing files without `--force`. Breaking: it no longer registers Ed25519 agents, writes a `.env` with a tenant API key, generates policies, or depends on `@gatepoint/sdk`, and the `gatepoint-integrate-agent` command is removed.
