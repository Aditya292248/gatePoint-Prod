---
"@gatepoint/gateway": minor
---

The gateway sends email through Resend when `RESEND_API_KEY` and `EMAIL_FROM` are set. A new password account then confirms its address from an emailed link, entering the password it was created with, before it can sign in with its password: `POST /v1/portal/signup` answers `202 {status: "verification_sent"}` instead of signing in, also for an address that already has an account (which is emailed a sign-in and reset link instead). Password reset (`/v1/portal/password-reset`) and resending the link (`/v1/portal/verify-email/resend`) are new, and workspace invitations are emailed (`email_sent` in the response; the link is still returned). Accounts that existed before are marked confirmed. Without the two variables, emails are logged instead of sent and sign-up works as before.
