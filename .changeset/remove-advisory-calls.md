---
"@gatepoint/sdk": minor
---

Remove the advisory `/v1/call` path. Agents call tools through the gateway's MCP server instead.

`@gatepoint/sdk` removes:

- `GatepointClient` methods `callTool`, `callHttp`, `preflightHttp`, `preflightFunction`, `submitIntent` and `completeToolCallDecision`.
- `GatepointAgent` methods `invokeTool`, `http`, `httpJson`, `get`, `post`, `put`, `patch`, `delete`, `head` and `options`.
- The `fetch-auto`, `fetch/decorator`, `function/decorator` and `function/auto` entry points, with `decorateGlobalFetch`, `getOriginalFetch`, `resetGatepointFetch`, `isFetchDecorated`, `GatepointFetchError`, `createFunctionProxy`, `registerFunctionProxy`, `GatepointFunctionError` and their deprecated `Conduit*` aliases (`resetConduitFetch`, `ConduitFetchError`, `ConduitFunctionError`).
- `deriveToolIdFromFunctionName` and the types `ToolCallRequest`, `ToolCallResponse`, `ToolCallResult`, `GatewayHttpRequest`, `HttpToolCallData`, `FunctionToolCallData`, `GatewayFunctionInvocation`, `HttpAliasOptions`, `HttpCallOptions`, `HttpRequestOptions`, `HttpRequestConfig`, `FunctionInvocationOptions`, and the `GatepointFetch*` / `ConduitFetch*` types.

Registration, certificates, `listPolicies`, `listKeys` and `revokeKey` are unchanged.
