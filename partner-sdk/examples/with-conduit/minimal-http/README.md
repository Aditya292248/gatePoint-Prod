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

After Conduit approves the request, the agent executes it locally and prints the
status code returned by `https://example.org`. If a policy blocks execution or
the upstream call fails before a response is available, the script reports that
no response was returned.
