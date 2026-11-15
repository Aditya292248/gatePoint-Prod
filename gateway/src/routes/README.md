# Gateway routes

Where each URL is handled. `app.ts` mounts `health.ts`, then `index.ts`, after the shared
middleware (CORS, helmet, cookies, rate limits, body parsing) and before the 404 and error
handlers. `index.ts` mounts the modules below in this order.

| File                       | URLs                                                                  | Who calls it                      |
| -------------------------- | --------------------------------------------------------------------- | --------------------------------- |
| `../oauth/router.ts`       | `/.well-known/*`, `/authorize`, `/token`, `/register`, `/revoke`      | MCP clients (OAuth 2.1)           |
| `../mcp/router.ts`         | `/mcp` (MCP streamable HTTP; mounted by `app.ts` before `health.ts`)  | MCP clients (grant/OAuth token)   |
| `health.ts`                | `/health`, `/healthz`, `/readyz`                                      | Load balancers, Docker            |
| `portal.ts`                | `/v1/portal/signup`, `/login`, `/logout`                              | Web UI (sign-in and sign-out)     |
| `portalGoogle.ts`          | `/v1/portal/google/start`, `/callback` (302 redirects)                | Browser (Sign in with Google)     |
| `tenants.ts`               | `POST /v1/tenants`                                                    | Operators (root admin token)      |
| `dashboard/tenant.ts`      | `/v1/dashboard/tenant`, `/v1/dashboard/tenant/api-key`                | Web UI (portal auth)              |
| `dashboard/pats.ts`        | `/v1/dashboard/personal-access-tokens`                                | Web UI (portal auth)              |
| `dashboard/agents.ts`      | `/v1/dashboard/agents`, `/agent-setup`, `/agents/:agentId/tool-calls` | Web UI (portal auth)              |
| `dashboard/agentGrants.ts` | `/v1/dashboard/agents/:agentId/grants`, `/grants/:grantId` (DELETE)   | Web UI (portal auth)              |
| `dashboard/summary.ts`     | `GET /v1/dashboard/summary`                                           | Web UI (portal auth)              |
| `dashboard/toolCalls.ts`   | read status, `/v1/dashboard/tool-calls/:callId/approve`, `/deny`      | Web UI (portal auth)              |
| `dashboard/approvals.ts`   | `/v1/dashboard/approvals` (inbox list), `/approvals/:approvalId`      | Web UI (portal auth)              |
| `dashboard/policies.ts`    | `/v1/dashboard/policies`, `/policies/generate`                        | Web UI (portal auth)              |
| `dashboard/rules.ts`       | `/v1/dashboard/rules`, `/rules/:agentKey/:actionId` (PUT, DELETE)     | Web UI (portal auth)              |
| `dashboard/connections.ts` | `/v1/dashboard/connections`, `/connections/:connectionId` (DELETE)    | Web UI (portal auth)              |
| `dashboard/audit.ts`       | `GET /v1/dashboard/audit` (decision log), `/audit/verify`             | Web UI (portal auth)              |
| `connections/google.ts`    | `/v1/connections/google/start`, `/callback` (302 redirects)           | Browser (signed-in session)       |
| `oauth/consent.ts`         | `/v1/oauth/consent/:requestId` (GET details, POST approve or deny)    | Consent screen (session)          |
| `agent/register.ts`        | `POST /v1/agents/register`                                            | SDK (tenant API key)              |
| `agent/auth.ts`            | `/v1/auth/challenge`, `/verify`, `/certificate`                       | SDK (agent key, then agent token) |
| `agent/policies.ts`        | `GET /v1/policies` (read-only)                                        | SDK (signed agent request)        |
| `agent/keys.ts`            | `/v1/agent/keys`, `/v1/agent/keys/:keyId/revoke`                      | SDK (signed agent request)        |
| `audit.ts`                 | `GET /v1/audit-logs`                                                  | Web UI (portal auth)              |

Authentication lives in `../middleware/`: `portalAuth.ts` (root token, portal session or
personal access token, plus CSRF for cookie sessions), `tenantApiKey.ts` and `agentAuth.ts`
(Bearer token, then the Ed25519 request signature).

Every dashboard and audit-log route runs `authenticateRootAdmin`, then
`requireTenantRole(minRole, { actors?, scopes? })` from `../middleware/requireTenantRole.ts`.
The guard sets `req.tenant` (`id`, `role`, `actor`); handlers read it with `tenantOf(req)`
and put `tenantId: tenant.id` in every Prisma `where`. Roles rank `VIEWER < REVIEWER <
ADMIN`; the root token counts as ADMIN of the tenant named in `X-Gatepoint-Tenant`.
`dashboard/isolation.test.ts` fails for a dashboard route without the guard, and calls
every dashboard route with another tenant's IDs against a real database. Shared helpers live in `../lib/`:
`asyncHandler.ts`, `ed25519.ts` (key and signature decoding) and `schemas.ts` (tenant and
agent ID validators).

Express matches routes in registration order, so keep the mount order in `index.ts`.
`routeTable.test.ts` snapshots the full route table; if it fails, a route moved, appeared or
disappeared.

Each module is an `express.Router()` mounted without a path, so `router.use(middleware)`
inside a module runs for every request that reaches that module, not only its own URLs.
Attach middleware to individual routes instead.
