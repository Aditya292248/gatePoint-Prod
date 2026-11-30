-- Read-only check for a database that was created before the `0_init` baseline migration
-- (with `prisma db push`, or with a few early migrations marked by hand). It tells you
-- which migrations to mark as applied and which to leave for `prisma migrate deploy`.
-- It changes nothing. See docs/legacy-database-recovery.md.
--
--   psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -f prisma/legacy-baseline-check.sql
--
-- Every line it prints starts with one of:
--   STOP:  do not mark anything; the reason follows. Marking migrations on a database it
--          does not describe would hide a missing or different schema.
--   RUN:   a Prisma command to run, in the order printed, with DATABASE_URL pointing at this
--          database (from gateway/ prefix it with `pnpm exec`; in the gateway image, run
--          it as printed).
--   NOTE:  something to know before you run the commands.
--
-- It assumes the tables are in the schema Postgres picks by default (usually `public`).
-- The table list below is the tables of 0_init that every legacy database has, and it must
-- match prisma/migrations/0_init/migration.sql (the dashboard assistant tables are left out
-- on purpose: 20261104120000 drops them, so legacy databases differ on them).

WITH
-- Migrations Prisma already recorded as finished, and the ones it recorded as started but
-- not finished (a failed run). _prisma_migrations may not exist, so it is read through
-- query_to_xml, which only runs when the table is there.
recorded AS (
  SELECT x::text AS name
  FROM unnest(
    CASE WHEN to_regclass('_prisma_migrations') IS NOT NULL
      THEN xpath('//migration_name/text()', query_to_xml(
        'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
        false, false, ''))
      ELSE ARRAY[]::xml[]
    END) AS x
),
unfinished AS (
  SELECT x::text AS name
  FROM unnest(
    CASE WHEN to_regclass('_prisma_migrations') IS NOT NULL
      THEN xpath('//migration_name/text()', query_to_xml(
        'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL',
        false, false, ''))
      ELSE ARRAY[]::xml[]
    END) AS x
),
tbl AS (
  SELECT table_name::text AS name
  FROM information_schema.tables
  WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
),
baseline(name) AS (
  VALUES ('Tenant'), ('Agent'), ('AgentKey'), ('Policy'), ('Approval'), ('Nonce'),
         ('RequestNonce'), ('TenantApiKey'), ('ToolCall'), ('AuditLog'), ('PortalUser'),
         ('TenantMembership'), ('PortalSession'), ('PortalPersonalAccessToken'), ('TestScenario')
),
col AS (
  SELECT table_name::text AS tbl, column_name::text AS name
  FROM information_schema.columns
  WHERE table_schema = current_schema()
),
-- How much of each migration's change is already in the database.
policy_cols AS (
  SELECT count(*) AS n FROM col
  WHERE tbl = 'Policy' AND name IN ('createdByAgentId', 'policyIdentifier', 'toolId', 'name',
    'description', 'schemaVersion', 'policyHash', 'updatedAt')
),
decided_cols AS (
  SELECT count(*) AS n FROM col
  WHERE tbl = 'Approval' AND name IN ('decidedByUserId', 'decidedAt')
),
enabled_index AS (
  SELECT count(*) AS n FROM pg_indexes
  WHERE schemaname = current_schema()
    AND indexname = 'Policy_tenantId_policyIdentifier_enabled_key'
    AND indexdef LIKE 'CREATE UNIQUE INDEX%WHERE%isEnabled%'
),
enabled_index_any AS (
  SELECT count(*) AS n FROM pg_indexes
  WHERE schemaname = current_schema()
    AND indexname = 'Policy_tenantId_policyIdentifier_enabled_key'
),
assistant AS (
  SELECT count(*) AS n FROM tbl
  WHERE name IN ('DashboardAssistantConversation', 'DashboardAssistantMessage')
),
-- How many enabled policies 20261117090000_remove_advisory_call_path will disable: every enabled
-- policy with a scope object whose scope.surface is not 'connector' (a missing surface counts as
-- 'legacy'). Read through query_to_xml so that a database with no "Policy" table does not fail here.
will_disable AS (
  SELECT CASE WHEN to_regclass('"Policy"') IS NOT NULL
    THEN (xpath('//n/text()', query_to_xml(
      'SELECT count(*) AS n FROM "Policy" WHERE "isEnabled" AND jsonb_typeof("policyJson"->''scope'') = ''object'' AND COALESCE("policyJson"->''scope''->>''surface'', ''legacy'') <> ''connector''',
      false, false, '')))[1]::text::int
    ELSE 0
  END AS n
),
-- Recorded migrations that are not 0_init or one of the five that came with or before it
-- (20261108120000 landed in the same commit as 0_init). A recorded migration after those means the
-- history has already moved past the baseline.
post_recorded AS (
  SELECT count(*) AS n FROM recorded
  WHERE name NOT IN ('0_init', '20240919120000_policy_metadata', '20261102120000_approval_decided_by',
    '20261103120000_policy_single_enabled_version', '20261104120000_drop_dashboard_assistant',
    '20261108120000_policy_updated_at_no_default')
),
-- The facts the plan below is built from.
f AS (
  SELECT
    EXISTS (SELECT 1 FROM tbl WHERE name = 'Tenant')                                   AS has_tenant,
    EXISTS (SELECT 1 FROM recorded WHERE name = '0_init')                              AS baselined,
    (SELECT n FROM post_recorded)                                                      AS post_recorded,
    (SELECT n FROM will_disable)                                                       AS will_disable,
    (SELECT n FROM policy_cols)                                                        AS policy_cols,
    (SELECT n FROM decided_cols)                                                       AS decided_cols,
    (SELECT n FROM enabled_index)                                                      AS enabled_index,
    (SELECT n FROM enabled_index_any)                                                  AS enabled_index_any,
    (SELECT n FROM assistant)                                                          AS assistant
),
-- Reasons to stop. Any row here means no RUN lines are printed.
problems(ord, msg) AS (
  SELECT 10, 'STOP: no Gatepoint tables here (there is no "Tenant" table). This is not a legacy database: point DATABASE_URL at the right one, or run `prisma migrate deploy` on an empty database.'
  FROM f WHERE NOT has_tenant
  UNION ALL
  SELECT 11, 'STOP: ' || (SELECT n FROM post_recorded) || ' migration(s) after the baseline are already recorded as applied, so this database''s history is already past the baseline and there is nothing to baseline. If it is a legacy database that `prisma db push` was run on after 0_init was marked, it does not describe this database: restore the backup. Otherwise run `prisma migrate deploy`.'
  FROM f WHERE has_tenant AND baselined AND post_recorded > 0
  UNION ALL
  SELECT 12, 'STOP: Prisma recorded ' || name || ' as started but not finished. A failed migration changed nothing (each runs as one transaction), so run `prisma migrate resolve --rolled-back ' || name || '` and then this check again. Do not use --applied: it would record work that never happened (its tables, triggers and indexes would never be created).'
  FROM unfinished
  UNION ALL
  SELECT 13, 'STOP: the "' || name || '" table of the baseline is missing. Either this database is older than 0_init (so marking 0_init as applied would be false) or a newer schema was pushed over it with `prisma db push`. Restore the backup.'
  FROM baseline
  WHERE name NOT IN (SELECT name FROM tbl) AND EXISTS (SELECT 1 FROM f WHERE has_tenant AND post_recorded = 0)
  UNION ALL
  SELECT 14, 'STOP: the table "' || name || '" is not in the baseline and no migration that creates it is recorded. This database was changed by a newer schema (for example `prisma db push` from a newer checkout, even after 0_init was marked) or holds other tables, and `db push` skips the triggers, indexes and data changes of the migrations. This procedure only covers databases from before 0_init; see "Databases that are ahead" in docs/legacy-database-recovery.md.'
  FROM tbl
  WHERE name NOT IN (SELECT name FROM baseline)
    AND name NOT IN ('_prisma_migrations', 'DashboardAssistantConversation', 'DashboardAssistantMessage')
    AND EXISTS (SELECT 1 FROM f WHERE post_recorded = 0)
  UNION ALL
  SELECT 15, 'STOP: "Policy" has only ' || policy_cols || ' of the 8 columns that 20240919120000 adds, so it was applied by hand or only in part. Fix the columns first, then run this check again.'
  FROM f WHERE has_tenant AND policy_cols NOT IN (0, 8)
  UNION ALL
  SELECT 16, 'STOP: "Approval" has only one of decidedByUserId and decidedAt (20261102120000). Fix the columns first, then run this check again.'
  FROM f WHERE has_tenant AND decided_cols NOT IN (0, 2)
  UNION ALL
  SELECT 17, 'STOP: the index Policy_tenantId_policyIdentifier_enabled_key exists but is not the unique partial index (WHERE "isEnabled") that 20261103120000 creates. Drop it or rename it, then run this check again.'
  FROM f WHERE has_tenant AND enabled_index_any > 0 AND enabled_index = 0
  UNION ALL
  SELECT 18, 'STOP: only one of the two dashboard assistant tables exists (20261104120000 drops both). Fix that first, then run this check again.'
  FROM f WHERE has_tenant AND assistant = 1
  UNION ALL
  -- Before 0_init is recorded, only the five migrations that came with or before it (20261108120000
  -- landed in the same commit as 0_init) can be in the history. Anything later was marked by hand
  -- without being run, and `migrate deploy` would skip it.
  SELECT 20, 'STOP: ' || r.name || ' is recorded as applied but 0_init is not, and it is not one of the migrations that predate 0_init. It was marked by hand without being run, so the database is missing its change. Restore a backup; do not mark anything.'
  FROM recorded r, f
  WHERE f.has_tenant AND NOT f.baselined
    AND r.name NOT IN ('20240919120000_policy_metadata', '20261102120000_approval_decided_by',
      '20261103120000_policy_single_enabled_version', '20261104120000_drop_dashboard_assistant',
      '20261108120000_policy_updated_at_no_default')
  UNION ALL
  -- A migration Prisma recorded must have its change in the database.
  SELECT 19, 'STOP: ' || r.name || ' is recorded as applied but its change is not in the database. The history does not describe this database; do not mark anything.'
  FROM recorded r, f
  WHERE f.has_tenant AND (
       (r.name = '20240919120000_policy_metadata'    AND f.policy_cols = 0)
    OR (r.name = '20261102120000_approval_decided_by' AND f.decided_cols = 0)
    OR (r.name = '20261103120000_policy_single_enabled_version' AND f.enabled_index = 0)
    OR (r.name = '20261104120000_drop_dashboard_assistant' AND f.assistant = 2))
),
-- What to mark as applied: 0_init, and each pre-baseline migration whose change is already
-- in the database and that Prisma has not recorded. Everything else is left to `migrate
-- deploy`, which runs it. 20261108120000_policy_updated_at_no_default is always left to
-- run: it only drops a column default, so it is safe whether or not the default is there.
marks(ord, name) AS (
  SELECT 20, '0_init'
  UNION ALL SELECT 21, '20240919120000_policy_metadata'    FROM f WHERE policy_cols = 8
  UNION ALL SELECT 22, '20261102120000_approval_decided_by' FROM f WHERE decided_cols = 2
  UNION ALL SELECT 23, '20261103120000_policy_single_enabled_version' FROM f WHERE enabled_index = 1
  UNION ALL SELECT 24, '20261104120000_drop_dashboard_assistant' FROM f WHERE assistant = 0
),
plan(ord, line) AS (
  SELECT ord, 'RUN: prisma migrate resolve --applied ' || name
  FROM marks WHERE name NOT IN (SELECT name FROM recorded)
  UNION ALL SELECT 30, 'RUN: prisma migrate deploy'
  UNION ALL SELECT 31, 'RUN: prisma migrate status'
  UNION ALL SELECT 5, 'NOTE: 20261104120000_drop_dashboard_assistant will run and permanently delete the dashboard assistant tables, with their conversations and messages. Take a backup first.'
  FROM f WHERE assistant = 2
  UNION ALL SELECT 6, 'NOTE: 20261103120000_policy_single_enabled_version will run: where a policy has several enabled versions it keeps the highest and disables the others.'
  FROM f WHERE enabled_index = 0
  UNION ALL SELECT 7, 'NOTE: 20261117090000_remove_advisory_call_path will run and disable ' || will_disable || ' enabled policies: every enabled policy whose scope.surface is not "connector" (a scope with no surface counts as the removed /v1/call path; a policy with no scope object stays enabled). Databases from before the baseline mostly have policies like that, so expect most or all of your enabled policies to be disabled: list them first (docs/legacy-database-recovery.md) and re-create the ones you still want as connector policies afterwards. It also deletes the stored test scenarios ("TestScenario").'
  FROM f WHERE NOT EXISTS (SELECT 1 FROM recorded WHERE name = '20261117090000_remove_advisory_call_path')
  UNION ALL SELECT 8, 'NOTE: 20261126120000_remove_agent_keys and 20261127120000_remove_tenant_api_keys will run and permanently delete "AgentKey", "Nonce", "RequestNonce" and "TenantApiKey" (the removed signed-agent API and tenant API keys), with their rows.'
  WHERE NOT EXISTS (SELECT 1 FROM recorded WHERE name = '20261126120000_remove_agent_keys')
  UNION ALL SELECT 4, 'NOTE: 0_init is already recorded as applied (an earlier attempt, or a half-finished one). This only marks what that attempt left unmarked.'
  FROM f WHERE baselined
)
SELECT line FROM (
  SELECT 1 AS grp, ord, msg AS line FROM problems
  UNION ALL
  SELECT 2, ord, line FROM plan WHERE NOT EXISTS (SELECT 1 FROM problems)
) AS out
ORDER BY grp, ord, line;
