---
---

Remove the `@gatepoint/sdk` signed-request client and the gateway routes that only it and the removed scaffolder called: `POST /v1/agents/register`, `/v1/auth/challenge`, `/v1/auth/verify`, `/v1/auth/certificate`, `GET /v1/policies`, `/v1/agent/keys` and `POST /v1/dashboard/agent-setup`. It was never published to npm. Agents connect to the gateway's `/mcp` URL with OAuth or a `gp_agt_` grant token.
