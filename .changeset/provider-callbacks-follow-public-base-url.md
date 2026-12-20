---
"@gatepoint/gateway": minor
---

Provider callback URLs now follow `PUBLIC_BASE_URL`: Google's Connect callback no longer defaults to `http://localhost:3000/v1/connections/google/callback` (in Docker Compose too), so a tunnel needs only `PUBLIC_BASE_URL`, and Gateway setup lists the exact URLs to register. A stack that set `PUBLIC_BASE_URL` to a tunnel but is used from localhost must either use the tunnel for the web UI too or set `GOOGLE_REDIRECT_URI` (and `GOOGLE_SIGNIN_REDIRECT_URI`) back to its localhost callbacks; the gateway warns about this at boot. Removing a provider in Gateway setup stops its connections at once, with a message that says an admin must set it up again.
