-- Read-only check, for after a recovery (docs/legacy-database-recovery.md, step 3), that the things
-- only the migrations create are in the database. `prisma migrate status` only compares history with
-- the migration files, and `prisma migrate diff` cannot see triggers, partial indexes, CHECK
-- constraints or storage parameters, so a table can exist, with the history saying its migration ran,
-- and still lack its append-only triggers or its credential-cleanup triggers.
--
--   psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -f prisma/legacy-baseline-verify.sql
--
-- Every line starts with OK: or MISSING:. Any MISSING: means the recovery is not finished: restore the
-- backup and start again from the check, do not start the gateway. Keep this list in step with the
-- migrations that create raw-SQL objects (the test in src/db/legacyBaseline.db.test.ts runs it after
-- every recovery).
--
-- It assumes the tables are in the schema Postgres picks by default (usually `public`).

WITH objs(label, present) AS (
  VALUES
    ('unique partial index Policy_tenantId_policyIdentifier_enabled_key (20261103120000)',
      EXISTS (SELECT 1 FROM pg_indexes
              WHERE schemaname = current_schema()
                AND indexname = 'Policy_tenantId_policyIdentifier_enabled_key'
                AND indexdef LIKE 'CREATE UNIQUE INDEX%WHERE%isEnabled%')),
    ('function delete_connection_credential (20261111120000)',
      EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE p.proname = 'delete_connection_credential' AND n.nspname = current_schema())),
    ('trigger Connection_delete_credential on "Connection" (20261111120000)',
      EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
              WHERE t.tgname = 'Connection_delete_credential' AND c.relname = 'Connection' AND NOT t.tgisinternal)),
    ('function delete_slack_installation_credential (20261122120000)',
      EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE p.proname = 'delete_slack_installation_credential' AND n.nspname = current_schema())),
    ('trigger SlackInstallation_delete_credential on "SlackInstallation" (20261122120000)',
      EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
              WHERE t.tgname = 'SlackInstallation_delete_credential' AND c.relname = 'SlackInstallation' AND NOT t.tgisinternal)),
    ('function decision_log_reject_change (20261123120000)',
      EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE p.proname = 'decision_log_reject_change' AND n.nspname = current_schema())),
    ('trigger DecisionLog_append_only on "DecisionLog" (20261123120000)',
      EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
              WHERE t.tgname = 'DecisionLog_append_only' AND c.relname = 'DecisionLog' AND NOT t.tgisinternal)),
    ('trigger DecisionLog_no_truncate on "DecisionLog" (20261123120000)',
      EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
              WHERE t.tgname = 'DecisionLog_no_truncate' AND c.relname = 'DecisionLog' AND NOT t.tgisinternal)),
    ('check constraint ToolCallRateLimit_bucket_check (20261128120000)',
      EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ToolCallRateLimit_bucket_check' AND contype = 'c')),
    ('storage parameter fillfactor=70 on "ToolCallRateLimit" (20261128120000)',
      EXISTS (SELECT 1 FROM pg_class
              WHERE relname = 'ToolCallRateLimit' AND relnamespace = current_schema()::regnamespace
                AND reloptions @> ARRAY['fillfactor=70']))
)
SELECT CASE WHEN present THEN 'OK: ' ELSE 'MISSING: ' END || label AS line
FROM objs
ORDER BY present, label;
