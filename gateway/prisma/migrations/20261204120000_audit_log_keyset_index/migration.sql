-- GET /v1/audit-logs pages newest first by a (timestamp, id) cursor (routes/audit.ts). This index
-- serves that order and bounds the scan at the cursor; it also covers everything the
-- (tenantId, timestamp) index did, so that one goes. Created first, so there is always one.
CREATE INDEX "AuditLog_tenantId_timestamp_id_idx" ON "AuditLog"("tenantId", "timestamp", "id");

DROP INDEX "AuditLog_tenantId_timestamp_idx";
