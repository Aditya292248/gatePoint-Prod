# Security Policy

Gatepoint sits between AI agents and the tools they call, so we treat security reports as a priority.

## Supported versions

Gatepoint is pre-1.0. Only the `main` branch receives security fixes; there are no maintained release branches yet.

| Version       | Supported |
| ------------- | --------- |
| `main`        | Yes       |
| Anything else | No        |

## Reporting a vulnerability

Please do not report security issues in public GitHub issues, pull requests or discussions.

Report them privately through GitHub Security Advisories:

1. Open the repository's **Security** tab.
2. Click **Report a vulnerability**.
3. Describe the issue, the affected component (`gateway/`, `partner-sdk/`, `web-ui/` or the setup guide in `docs/setup/`), steps to reproduce, and the impact you expect.

## What to expect

- We aim to acknowledge a report within 3 business days.
- We aim to send an initial assessment, including whether we accept the issue and how severe we think it is, within 7 business days.
- We will keep you updated while a fix is in progress and credit you in the advisory unless you ask us not to.

These are targets for a small volunteer-run project, not guarantees. If you have not heard back within a week, add a comment to the advisory.

## Scope

In scope: anything that lets a caller get around tenant isolation, authentication (root admin token, tenant API keys, agent signatures, personal access tokens), policy evaluation, the approval flow or audit logging.

Out of scope: issues that require an already-compromised host or leaked secrets, and findings in third-party dependencies with no demonstrated impact on Gatepoint.
