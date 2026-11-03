# Ecommerce Agent Workspace

This folder now treats the agent backend and the sample storefront as two
completely independent packages so it is clear what code ships to end users and
what stays on trusted infrastructure. Each package owns its own `node_modules`
tree and build tooling so there is no implicit coupling through an npm
workspace.

## Package layout

```
backend/   # Node/Express + Conduit-enabled agent service (private deployment)
frontend/  # Vite React storefront that talks to the backend API (public bundle)
```

The backend continues to install the Conduit fetch decorator (via
`conduit/fetch-auto`) so every credentialed HTTP call originates from the server
process. Conduit now also wraps the service layer with the
`createFunctionProxy` helper so Express handlers invoke business logic through a
gateway-approved function boundary. Set `CONDUIT_FUNCTION_PROXY=1` (plus the
standard Conduit environment variables: `BASE_URL`, `TENANT_ID`, `AGENT_ID`,
`TENANT_API_KEY`, agent key material, etc.) when starting the backend to enable
gateway mediation for these function calls. Without that flag the service runs
locally and skips the proxy to remain compatible with tenants that do not yet
support function tooling.

The frontend bundle never contains Conduit credentials or decorators; it only
talks to the backend API at `http://localhost:3001/api`.

## Agent key

The repository does not ship an agent private key. Generate your own Ed25519
key pair with the partner SDK helper (run `npm install` in `partner-sdk/` first):

```bash
cd ../partner-sdk && node generate-keys.mjs
```

Register the printed `AGENT_PUBLIC_KEY_B64URL` with the gateway, then give the
backend the private half, either inline as `AGENT_PRIVATE_KEY_B64URL` or saved
to a file referenced by `AGENT_PRIVATE_KEY_PATH`. The path is resolved from the
backend's working directory (`backend/`), so for a key saved as
`backend/agent.ed25519` set `AGENT_PRIVATE_KEY_PATH=./agent.ed25519`. Key files
(`*.ed25519`) and `.env` files are git-ignored; never commit them.

## Running locally

Install dependencies separately inside each package:

```bash
cd backend && npm install
cd ../frontend && npm install
```

From the `ecommerce-agent` directory you can use the helper scripts (they just
proxy into each package):

```bash
# Start the trusted agent backend (sets up fetch decoration and Express API)
npm run backend:server

# Launch the storefront development server
npm run frontend:dev
```

Database and other backend maintenance commands remain available under the
`backend:db:*` namespace (generate, push, studio, migrate, seed). You can always
`cd backend` or `cd frontend` and run the original package scripts directly if
you prefer; the helper scripts simply call `npm --prefix <package>` for
convenience.
