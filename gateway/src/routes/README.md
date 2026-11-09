# Gateway routes

Where each URL is handled. `app.ts` mounts `health.ts`, then `../index.ts`, after the shared
middleware (CORS, helmet, cookies, rate limits, body parsing) and before the 404 and error
handlers. `../index.ts` mounts the modules below in this order.

| File                | URLs                                             | Who calls it                      |
| ------------------- | ------------------------------------------------ | --------------------------------- |
| `health.ts`         | `/health`, `/healthz`, `/readyz`                 | Load balancers, Docker            |
| `portal.ts`         | `/v1/portal/signup`, `/login`, `/logout`         | Web UI (sign-in and sign-out)     |
| `tenants.ts`        | `POST /v1/tenants`                               | Operators (root admin token)      |
| `../index.ts`       | `/v1/dashboard/*` (moves here in the next PR)    | Web UI (portal auth)              |
| `agent/register.ts` | `POST /v1/agents/register`                       | SDK (tenant API key)              |
| `agent/auth.ts`     | `/v1/auth/challenge`, `/verify`, `/certificate`  | SDK (agent key, then agent token) |
| `agent/policies.ts` | `GET /v1/policies` (read-only)                   | SDK (signed agent request)        |
| `agent/calls.ts`    | `/v1/call`, `/v1/call/complete`                  | SDK (signed agent request)        |
| `agent/keys.ts`     | `/v1/agent/keys`, `/v1/agent/keys/:keyId/revoke` | SDK (signed agent request)        |
| `../index.ts`       | `GET /v1/audit-logs` (moves here in the next PR) | Web UI (portal auth)              |

Authentication lives in `../middleware/`: `portalAuth.ts` (root token, portal session or
personal access token, plus CSRF for cookie sessions), `tenantApiKey.ts` and `agentAuth.ts`
(Bearer token, then the Ed25519 request signature). Shared helpers live in `../lib/`:
`asyncHandler.ts`, `ed25519.ts` (key and signature decoding) and `schemas.ts` (tenant and
agent ID validators).

Express matches routes in registration order, so keep the mount order in `../index.ts`.
`routeTable.test.ts` snapshots the full route table; if it fails, a route moved, appeared or
disappeared.

Each module is an `express.Router()` mounted without a path, so `router.use(middleware)`
inside a module runs for every request that reaches that module, not only its own URLs.
Attach middleware to individual routes instead.
