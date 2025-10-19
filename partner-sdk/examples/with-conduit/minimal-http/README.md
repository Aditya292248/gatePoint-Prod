# Minimal HTTP Agent

This folder shows the bare minimum required to invoke Conduit's HTTP tool from
a custom agent. All configuration lives beside the source files so you can copy
this directory, tweak the env file, and run your own experiments without
impacting other agents.

## Usage

1. Duplicate `env/.env.example` into a local override such as
   `env/.env.dev.local`, fill in your tenant credentials, and point
   `CONDUIT_ENV_FILE` at that file:

   ```bash
   export CONDUIT_ENV_FILE=examples/with-conduit/minimal-http/env/.env.dev.local
   ```

2. Build the SDK and execute the runner:

   ```bash
   npm run run:minimal-http
   ```

Importing `@conduit/partner-sdk/fetch-auto` is the only change needed in the
agent. The decorator overrides the global `fetch` implementation, submits the
request to Conduit for approval, and then executes the HTTP call locally when
approved. The script prints the status code returned by `https://example.org`.
