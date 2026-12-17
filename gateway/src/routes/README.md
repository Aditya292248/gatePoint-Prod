# Gateway routes

Where each URL is handled. `app.ts` mounts `health.ts`, then `index.ts`, after the shared
middleware (CORS, helmet, cookies, rate limits, body parsing) and before the 404 and error
handlers. `index.ts` mounts the modules below in this order.

| File                       | URLs                                                                                            | Who calls it                    |
| -------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------- |
| `../oauth/router.ts`       | `/.well-known/*`, `/authorize`, `/token`, `/register`, `/revoke`                                | MCP clients (OAuth 2.1)         |
| `../mcp/router.ts`         | `/mcp` (MCP streamable HTTP; mounted by `app.ts` before `health.ts`)                            | MCP clients (grant/OAuth token) |
| `health.ts`                | `/health`, `/healthz`, `/readyz`                                                                | Load balancers, Docker          |
| `portal.ts`                | `/v1/portal/signup`, `/login`, `/logout`                                                        | Web UI (sign-in and sign-out)   |
| `portalEmail.ts`           | `/v1/portal/verify-email[/resend]`, `/password-reset[/confirm]` (emailed links)                 | Web UI (verify and reset pages) |
| `portalGoogle.ts`          | `/v1/portal/google/start`, `/callback` (302 redirects)                                          | Browser (Sign in with Google)   |
| `portalInvites.ts`         | `/v1/portal/invites/lookup`, `/accept` (workspace invitations)                                  | Web UI (join page)              |
| `tenants.ts`               | `POST /v1/tenants`                                                                              | Operators (root admin token)    |
| `dashboard/tenant.ts`      | `GET /v1/dashboard/tenant`                                                                      | Web UI (portal auth)            |
| `dashboard/pats.ts`        | `/v1/dashboard/personal-access-tokens`                                                          | Web UI (portal auth)            |
| `dashboard/agents.ts`      | `/v1/dashboard/agents`, `/agents/:agentId` (DELETE)                                             | Web UI (portal auth)            |
| `dashboard/agentGrants.ts` | `/v1/dashboard/agents/:agentId/grants`, `/grants/:grantId` (DELETE)                             | Web UI (portal auth)            |
| `dashboard/toolCalls.ts`   | `/v1/dashboard/tool-calls/:callId/approve`, `/deny`                                             | Web UI (portal auth)            |
| `dashboard/approvals.ts`   | `/v1/dashboard/approvals` (inbox list), `/approvals/:approvalId`                                | Web UI (portal auth)            |
| `dashboard/policies.ts`    | `GET /v1/dashboard/policies`, `/policies/:policyId` (DELETE)                                    | Web UI (portal auth)            |
| `dashboard/rules.ts`       | `/v1/dashboard/rules`, `/rules/:agentKey[/:actionId[/preview]]` (PATCH; PUT, DELETE; POST)      | Web UI (portal auth)            |
| `dashboard/connections.ts` | `/v1/dashboard/connections`, `/connections/:connectionId` (DELETE)                              | Web UI (portal auth)            |
| `dashboard/slack.ts`       | `/v1/dashboard/slack`, `/slack/install`, `/slack/callback`, `/slack/channels`, `/slack/channel` | Web UI (portal auth)            |
| `dashboard/audit.ts`       | `GET /v1/dashboard/audit` (decision log), `/audit/verify`, `/audit/checkpoint[/verify, /key]`   | Web UI (portal auth)            |
| `dashboard/logs.ts`        | `GET /v1/dashboard/logs`, `/logs/filters`, `/logs/:logId`                                       | Web UI (portal auth)            |
| `dashboard/onboarding.ts`  | `GET /v1/dashboard/onboarding` (first-run checklist, `/mcp` URL)                                | Web UI (signed-in session)      |
| `dashboard/members.ts`     | `/v1/dashboard/members[/:userId]`, `/invites[/:inviteId[/resend]]`                              | Web UI (portal auth)            |
| `dashboard/people.ts`      | `/v1/dashboard/people/:userId/permissions`, `/rules/:actionId`, `/self-rules/:actionId`         | Web UI (portal auth)            |
| `connections/oauth2.ts`    | `/v1/connections/<provider>/start`, `/callback` (302 redirects)                                 | Browser (signed-in session)     |
| `connections/github.ts`    | `/v1/connections/github/start`, `/callback` (302 redirects)                                     | Browser (signed-in session)     |
| `oauth/consent.ts`         | `/v1/oauth/consent/:requestId` (GET details, POST approve or deny)                              | Consent screen (session)        |
| `audit.ts`                 | `GET /v1/audit-logs`                                                                            | API clients (portal auth)       |
| `demo.ts`                  | `/v1/demo/mode`, `/invitations/status`, `/redeem`, `/current`, `/progress`                      | Demo pages (DEMO_MODE)          |
| `admin/providers.ts`       | `/v1/admin/providers`, `/providers/:id` (PUT, DELETE)                                           | Gateway setup (instance admin)  |

Authentication lives in `../middleware/`: `portalAuth.ts` (root token, portal session or
personal access token, plus CSRF for cookie sessions).

Every dashboard and audit-log route runs `authenticateRootAdmin`, then
`requireTenantRole(minRole, { actors? })` from `../middleware/requireTenantRole.ts`.
The guard sets `req.tenant` (`id`, `role`, `actor`); handlers read it with `tenantOf(req)`
and put `tenantId: tenant.id` in every Prisma `where`. Roles rank `VIEWER < REVIEWER <
ADMIN`; the root token counts as ADMIN of the tenant named in `X-Gatepoint-Tenant`.
`dashboard/isolation.test.ts` fails for a dashboard route without the guard, and calls
every dashboard route with another tenant's IDs against a real database. Helpers shared by route
modules live in `dashboard/shared.ts` (signed-in user, action lookup, concurrent-write 409),
`connections/shared.ts` (browser-redirect OAuth flows) and `../lib/`.

Express matches routes in registration order, so keep the mount order in `index.ts`.
`routeTable.test.ts` snapshots the full route table; if it fails, a route moved, appeared or
disappeared.

Each module is an `express.Router()` mounted without a path, so `router.use(middleware)`
inside a module runs for every request that reaches that module, not only its own URLs.
Attach middleware to individual routes instead.
