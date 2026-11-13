---
"@gatepoint/sdk": minor
"@gatepoint/policy": minor
---

Remove the advisory `/v1/call` path. The SDK drops `callTool`, `callHttp`, `preflightHttp`, `preflightFunction`, `submitIntent`, `completeToolCallDecision`, the `GatepointAgent` tool and HTTP methods, and the `fetch-auto`, `fetch/decorator`, `function/decorator` and `function/auto` entry points; agents call tools through the gateway's MCP server instead. `@gatepoint/policy` drops `scope.surface`, `PolicySurface` and the evaluation context's `surface`: every policy applies to connector actions, and a stored `surface` key is ignored.
