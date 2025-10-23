# Ecommerce Agent Workspace

This folder now treats the agent backend and the sample storefront as two
separate packages so it is clear what code ships to end users and what stays on
trusted infrastructure.

## Package layout

```
backend/   # Node/Express + Conduit-enabled agent service (private deployment)
frontend/  # Vite React storefront that talks to the backend API (public bundle)
```

The backend continues to install the Conduit fetch decorator (via
`conduit/fetch-auto`) so every credentialed HTTP call originates from the server
process. The frontend bundle never contains Conduit credentials or decorators;
it only talks to the backend API at `http://localhost:3001/api`.

## Running locally

From the `ecommerce-agent` directory you can use the workspace scripts:

```bash
# Start the trusted agent backend (sets up fetch decoration and Express API)
npm run backend:server

# Launch the storefront development server
npm run frontend:dev
```

Database and other backend maintenance commands remain available under the
`backend:db:*` namespace (generate, push, studio, migrate, seed).

You can also `cd backend` or `cd frontend` and run the original package scripts
directly if you prefer.
