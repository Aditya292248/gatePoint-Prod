---
---

Page the gateway's audit feeds by a signed keyset cursor. `GET /v1/audit-logs` takes `cursor` (the previous page's `nextCursor`) instead of `offset`, and `GET /v1/dashboard/audit` takes `cursor` instead of `before`. A cursor is opaque and only valid for the tenant, feed and filters it was issued for; anything else answers `400 invalid_cursor`. `offset` and a bare `before=<seq>` still work for one release and answer with a `Deprecation: true` header. `total` on `/v1/audit-logs` is now `null` on pages read with a cursor.

Breaking for anyone alerting on the ops audit log: a read of `/v1/audit-logs` is now recorded as `audit_log.read`, with the reader's user, credential kind and current role, instead of `tenant.auth.success` with `userId: "admin"`. A refused cursor is recorded as `audit_log.cursor_rejected`, at most once per reader, feed and 10 minutes. Changing `ROOT_ADMIN_TOKEN` ends every outstanding cursor: readers start again from the first page.

Deploy the gateway before the web UI: the new Activity page sends `cursor`, which an older gateway refuses.
