# create-gatepoint-app

Connects an MCP client to a [Gatepoint](https://github.com/Aditya292248/gatePoint-Prod) gateway. Gatepoint holds the OAuth credentials, runs the tool calls itself and applies your Allow / Ask / Block rules, so the client only needs the gateway's MCP endpoint.

```bash
pnpm create gatepoint-app            # or: npx create-gatepoint-app
pnpm create gatepoint-app my-project --url https://gatepoint.example.com --client cursor --yes
```

## What it writes

| File                        | When                                 | Contents                                                                                  |
| --------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `.mcp.json`                 | always                               | A `gatepoint` streamable HTTP server at `<url>/mcp` (Claude Code project scope).          |
| `.gitignore`                | always (appended to if it exists)    | `.env*`, `!.env.example`, `*.ed25519`, `node_modules/`, `dist/`.                          |
| `.cursor/mcp.json`          | `--client cursor`                    | The same server for Cursor.                                                               |
| `.env.example`              | `--auth token` or `--client generic` | An empty `GATEPOINT_AGENT_TOKEN=` line (appended if the file exists).                     |
| `package.json`, `agent.mjs` | `--client generic`                   | A Node script that connects with `@modelcontextprotocol/sdk` and lists the agent's tools. |

Files that already exist are not changed unless you pass `--force`. With `--force`, the `gatepoint` entry is added to an existing MCP config file and its other servers are kept. `.gitignore` and `.env.example` are only ever appended to.

## Signing in

- **Browser sign-in (default, `--auth oauth`).** The client discovers the gateway's OAuth server and opens a consent page. No token is stored by this CLI.
- **Agent token (`--auth token`).** For CI and scripts. Create a grant for the agent (`POST /v1/dashboard/agents/<agent-id>/grants`; the `gp_agt_...` token is shown once) and put it in `GATEPOINT_AGENT_TOKEN` (or the name you pass with `--token-env`). The config files reference the variable (`${GATEPOINT_AGENT_TOKEN}` in `.mcp.json`, `${env:GATEPOINT_AGENT_TOKEN}` in `.cursor/mcp.json`); the token value is never written.

For Claude Code, the CLI also prints both commands:

```bash
claude mcp add --transport http gatepoint https://gatepoint.example.com/mcp
claude mcp add --transport http gatepoint https://gatepoint.example.com/mcp --header "Authorization: Bearer $GATEPOINT_AGENT_TOKEN"
```

Claude Desktop uses browser sign-in only: add the URL under Settings > Connectors > Add custom connector.

## Options

```
create-gatepoint-app [directory] [options]

  -u, --url <url>         Gateway URL (https, or http on localhost)
  -c, --client <client>   claude-code | claude-desktop | cursor | generic
      --auth <mode>       oauth (default) | token
      --token-env <name>  Environment variable that holds the agent token (default GATEPOINT_AGENT_TOKEN)
  -f, --force             Update files that already exist (other MCP servers are kept)
  -y, --yes               Do not ask; use flags and defaults (requires --url)
      --install           Install the generic starter's dependencies (--no-install to skip)
```

The gateway URL must use https. Plain http is accepted only for `localhost`, `*.localhost`, `127.0.0.1` and `[::1]`.

## Development

```bash
pnpm --filter create-gatepoint-app test
```
