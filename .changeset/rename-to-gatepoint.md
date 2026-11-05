---
"@gatepoint/sdk": minor
"create-gatepoint-app": minor
---

Rename the packages to Gatepoint names. The SDK, previously the `conduit` package, is now `@gatepoint/sdk`: update imports from `conduit` and `conduit/*` to `@gatepoint/sdk` and `@gatepoint/sdk/*`. The scaffolder, previously `create-agent-gateway-app`, is now `create-gatepoint-app`, and its `conduit-integrate-agent` command is now `gatepoint-integrate-agent`. Generated projects depend on `@gatepoint/sdk`: through a `file:` path when run from a repository checkout, and on the matching `@gatepoint/sdk` release when run from npm.
