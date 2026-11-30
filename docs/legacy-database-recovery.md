# Adopting the migration history on a legacy database

Gatepoint's schema used to be created with `prisma db push`, which records no migration history. The `0_init` baseline migration came later, so a database made the old way has tables but no (or only a partial) `_prisma_migrations` table. `prisma migrate deploy` then refuses to touch it:

- `P3005: The database schema is not empty`, or
- `P3018 ... type "ApprovalStatus" already exists`.

Both mean the same thing: Prisma wants to run `0_init` against tables that are already there. The fix is to tell Prisma which migrations the database already has (`prisma migrate resolve --applied`), then let `prisma migrate deploy` run the rest. The hard part is that **which migrations the database already has depends on when it was created**, so marking a fixed list is wrong for some databases. A wrong list either fails halfway (`relation ... already exists`) or, worse, succeeds and leaves a schema that does not match its history.

This page gives a check that works out the right list for your database, and says what to do for each answer. It changes nothing until you run the commands it prints.

## Before you start

1. **Back up the database.** The dump holds every row, including secrets, so keep it private and do not commit it. Several of the migrations that will run delete data on purpose (see [What the migrations will do to your data](#what-the-migrations-will-do-to-your-data)), and a migration cannot be undone.

   From a checkout with a local Postgres (`pg_dump` and `psql` installed):

   ```bash
   pg_dump --format=custom --file=gatepoint-before-baseline.dump "$DATABASE_URL"
   ```

   With the Docker Compose stack (add `-f docker-compose.prod.yml` to every `docker compose` command below if that is the file you run):

   ```bash
   docker compose exec -T postgres pg_dump -U gatepoint --format=custom --file=/tmp/before-baseline.dump gatepoint
   docker compose cp postgres:/tmp/before-baseline.dump ./gatepoint-before-baseline.dump
   docker compose exec -T postgres rm /tmp/before-baseline.dump
   ```

   (The last line removes the copy left inside the container.)

2. **Stop the gateway**, so nothing writes while you work. With Compose: `docker compose stop gateway`. Leave Postgres and its volume alone. Do not use `down -v`: it deletes the volume.

3. Know how you will run the Prisma commands. Wherever this page says `prisma ...`:

   | Where you run it                      | Run                                                            |
   | ------------------------------------- | -------------------------------------------------------------- |
   | A source checkout, from `gateway/`    | `pnpm exec prisma ...` with `DATABASE_URL` set to the database |
   | The Compose stack (the gateway image) | `docker compose run --rm --no-deps gateway prisma ...`         |

4. **Write down what is in the database**, to compare after step 2. Run this with `psql` the same way as the check in step 1 (replace the file with `-c "<the query>"`, or paste it in a `psql` session):

   ```sql
   SELECT (SELECT count(*) FROM "Tenant") AS tenants, (SELECT count(*) FROM "PortalUser") AS users,
          (SELECT count(*) FROM "Agent") AS agents, (SELECT count(*) FROM "Policy") AS policies,
          (SELECT count(*) FROM "Policy" WHERE "isEnabled") AS enabled_policies,
          (SELECT count(*) FROM "ToolCall") AS tool_calls, (SELECT count(*) FROM "Approval") AS approvals;

   -- Which enabled policies there are, and which "surface" each was written for.
   SELECT id, "tenantId", version, "policyJson"->'scope'->>'surface' AS surface
   FROM "Policy" WHERE "isEnabled" ORDER BY "tenantId", version;
   ```

   One migration that will run (`20261117090000`) **disables every enabled policy whose `surface` is not `connector`**, and databases from before the baseline mostly hold policies written for the removed `/v1/call` path. Expect `enabled_policies` to drop, possibly to zero: that is the migration working, not the recovery failing, but a disabled policy no longer governs anything, so re-create the ones you still want as connector policies afterwards.

## Step 1: find out which version you have

Run the read-only check, [`gateway/prisma/legacy-baseline-check.sql`](../gateway/prisma/legacy-baseline-check.sql), against the database. It prints lines that start with `STOP:`, `NOTE:` or `RUN:`.

From a checkout (bash or PowerShell):

```bash
psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -f gateway/prisma/legacy-baseline-check.sql
```

With the Compose stack, bash:

```bash
docker compose exec -T postgres psql -U gatepoint -d gatepoint -At -v ON_ERROR_STOP=1 < gateway/prisma/legacy-baseline-check.sql
```

With the Compose stack, PowerShell (it has no `<`):

```powershell
Get-Content gateway/prisma/legacy-baseline-check.sql -Raw | docker compose exec -T postgres psql -U gatepoint -d gatepoint -At -v ON_ERROR_STOP=1
```

What the output means:

- **Any `STOP:` line**: do not mark anything. The line says why; see [When the check says STOP](#when-the-check-says-stop). No `RUN:` lines are printed alongside a `STOP:`.
- **`NOTE:` lines**: read them. They say which of the migrations that are about to run delete data.
- **`RUN:` lines**: your plan. They are the commands for step 2, in order.

The check looks in the schema Postgres picks by default (`public` unless your connection sets a `search_path`); a database whose Gatepoint tables live elsewhere gets the "no Gatepoint tables" `STOP:`. The plan is built from what is actually in your database, so it matches the version you have. The versions that exist are:

| Version   | What the database looks like                                                                 | Typically created by               | The check marks as applied                                           | `migrate deploy` then runs                |
| --------- | -------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------- | ----------------------------------------- |
| 0         | `Policy` has no `policyIdentifier` (the schema of `0_init` itself; rare)                     | `db push` before the policy engine | `0_init`                                                             | `20240919120000` onward                   |
| 1         | `Policy` has `policyIdentifier`; `Approval` has no `decidedByUserId`; assistant tables exist | `db push` before 2026-11-02        | `0_init`, `20240919120000`                                           | `20261102120000` onward                   |
| 2         | `Approval` has `decidedByUserId`; assistant tables still exist                               | `db push` on 2026-11-02 or 03      | the above, plus `20261102120000`                                     | `20261103120000` onward                   |
| 3         | the assistant tables are gone                                                                | `db push` 2026-11-04 to 11-08      | the above, plus `20261104120000`                                     | `20261103120000`, `20261108120000` onward |
| 3, Docker | as 3, and the index `Policy_tenantId_policyIdentifier_enabled_key` already exists            | the Docker image of that time      | the above, plus `20261103120000` (it would fail: the index is there) | `20261108120000` onward                   |

"The above" means every migration marked by the version before it. Versions 1 to 3 are named after the migrations' contents; the dates are only a guide to which gateway built your database, so trust the check, not the date. If `_prisma_migrations` already has some rows (you ran `migrate resolve` or `migrate deploy` for some of these earlier), the check leaves those out of the plan, and stops if a recorded migration's change is missing from the database.

Why the old image matters: until the baseline was added, the Docker image ran `prisma db push` and then created the partial unique index `Policy_tenantId_policyIdentifier_enabled_key` itself, because `db push` cannot. A database from that image already has the index. A database from a manual `db push` does not, and `20261103120000` has to create it (and, first, disable all but the highest enabled version of any policy that has several).

## Step 2: run the plan

Run the `RUN:` lines in order, as printed, from `gateway/` or through the gateway image (see [Before you start](#before-you-start)). For a version 3 database from a Docker volume the plan looks like this:

```text
RUN: prisma migrate resolve --applied 0_init
RUN: prisma migrate resolve --applied 20240919120000_policy_metadata
RUN: prisma migrate resolve --applied 20261102120000_approval_decided_by
RUN: prisma migrate resolve --applied 20261103120000_policy_single_enabled_version
RUN: prisma migrate resolve --applied 20261104120000_drop_dashboard_assistant
RUN: prisma migrate deploy
RUN: prisma migrate status
```

`migrate resolve --applied` only writes a row to `_prisma_migrations`; it does not run any SQL. `migrate deploy` applies the migrations that are left. `migrate status` should end with `Database schema is up to date!`.

## Step 3: check the result

1. `prisma migrate status` says `Database schema is up to date!` (the last `RUN:` line did that).
2. The database matches `schema.prisma`. `migrate status` only compares history with the migration files, so it cannot tell that a migration marked as applied did not really happen. This can, for tables, columns, enums and ordinary indexes.

   ```bash
   # from gateway/, with DATABASE_URL set
   pnpm exec prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code
   ```

   ```bash
   # the Compose stack
   docker compose run --rm --no-deps gateway sh -c 'prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code'
   ```

   Exit code 0 and `No difference detected.` is the answer you want. Exit code 2 prints what differs: restore the backup and do not start the gateway. `migrate diff` does not see triggers, partial indexes, CHECK constraints or data changes, so it cannot vouch for those: a migration marked as applied by mistake can leave the partial unique index on enabled policy versions missing and nothing will say so. That is why the plan comes from the check and not from a list.

3. The things only the migrations create are there. [`gateway/prisma/legacy-baseline-verify.sql`](../gateway/prisma/legacy-baseline-verify.sql) checks the partial unique index, the append-only triggers on `DecisionLog` (what makes the decision log tamper-evident), the credential-cleanup triggers on `Connection` and `SlackInstallation`, and the rate-limit constraint. Run it like the check in step 1 (a different file name; same `psql`, `docker compose exec` or PowerShell form):

   ```bash
   psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -f gateway/prisma/legacy-baseline-verify.sql
   ```

   Every line must start with `OK:`. A `MISSING:` line means a table exists without what its migration was meant to create (for example, a `DecisionLog` that accepts `UPDATE` and `DELETE`): restore the backup, do not start the gateway, and start again from step 1.

4. Your rows are still there. Run the counts from [Before you start](#before-you-start) again. `tenants`, `users`, `agents`, `policies`, `tool_calls` and `approvals` should match; `enabled_policies` drops by however many policies `20261117090000` disabled (the `NOTE:` in step 1 gave the number). Only the tables listed under [What the migrations will do to your data](#what-the-migrations-will-do-to-your-data) lose rows.

Then start the gateway again (`docker compose up -d gateway`). From now on it runs `prisma migrate deploy` on each start, as for any other database.

## When the check says STOP

Nothing has been changed. Do not work around a `STOP:` by marking migrations by hand: `migrate resolve --applied` never checks the schema, so it will record a migration as run when it was not. Marking one whose change is a column fails later in `migrate deploy`, in a migration that happens to read that column; marking one whose change is the partial index succeeds and leaves the index missing (both are in the [tests](#how-this-is-tested)).

| The `STOP:` line says                                                                            | What it means, and what to do                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| no Gatepoint tables here                                                                         | Wrong database, or an empty one. Check `DATABASE_URL`. On an empty database, run `prisma migrate deploy`; there is nothing to baseline.                                                                                                                                                                                                                |
| the `<table>` table of the baseline is missing                                                   | The database is older than `0_init` (or was damaged). Marking `0_init` would be false. Restore a backup, or recreate the database with `prisma migrate deploy` and re-enter the data.                                                                                                                                                                  |
| the table `<name>` is not in the baseline                                                        | The database has a newer schema than the baseline, with no migration recorded that created it. See [Databases that are ahead](#databases-that-are-ahead). It also fires after `0_init` was marked, if `prisma db push` was run after that.                                                                                                             |
| N migration(s) after the baseline are already recorded                                           | The history is already past the baseline: nothing to baseline here. If this is a database that was mis-recovered (see above), restore the backup; otherwise run `prisma migrate deploy`.                                                                                                                                                               |
| `<migration>` as started but not finished                                                        | An earlier `migrate deploy` failed on it. A migration file runs as one transaction, so a failed one changed nothing: run `prisma migrate resolve --rolled-back <migration>`, then run the check again. **Never `--applied`**: it would record work that never happened, and the tables, triggers and indexes of that migration would never be created. |
| `<migration>` is recorded as applied but its change is not in the database                       | The history says something the schema does not. Someone marked it by hand on the wrong version. Do not mark anything else; restore the backup and start again from step 1.                                                                                                                                                                             |
| `"Policy"` has only N of the 8 columns, or only one of the `Approval` or assistant-table changes | A migration was applied by hand or in part. Finish or undo that by hand, then run the check again.                                                                                                                                                                                                                                                     |
| `<migration>` is recorded as applied but 0_init is not                                           | A migration newer than the baseline was marked by hand and never run, so `migrate deploy` would skip it. Restore a backup; do not mark anything.                                                                                                                                                                                                       |
| the index ... exists but is not the unique partial index                                         | Something else owns that index name. Rename or drop it, then run the check again.                                                                                                                                                                                                                                                                      |

## Databases that are ahead

If the database was created or updated with `prisma db push` from a **newer** checkout (after `20261109120000`), it already has tables the baseline does not (`VaultedCredential`, `Connection`, `DecisionLog` and so on) and no history that says how it got there. The check stops on it, because marking migrations on it would need a per-migration check that this procedure does not have, and `db push` also skips the triggers, partial indexes and data changes in those migrations (a `DecisionLog` made by `db push` has no append-only triggers).

This includes the shortcut an older version of the README suggested: mark `0_init` and three more migrations, then "if the database is behind `schema.prisma`, run `prisma db push` once first". Do not do that. If it was already done, the check stops with the same message even though `0_init` is recorded, and `migrate deploy` fails on it, so restore the backup and start again from step 1 on the original database.

There is no validated in-place path for these. Keep the backup, then either use a new database built with `prisma migrate deploy` and copy the rows you need into it, or open an issue with the output of the check.

## What the migrations will do to your data

These are in the migrations that `migrate deploy` runs on a legacy database, so they are not part of the baseline step, but you should know them before you run it. The check prints a `NOTE:` for each one that applies.

- `20261103120000_policy_single_enabled_version`: where one policy identifier has several enabled versions, keeps the highest and sets `isEnabled = false` on the others. No row is deleted.
- `20261104120000_drop_dashboard_assistant`: drops the dashboard assistant tables and every conversation and message in them.
- `20261117090000_remove_advisory_call_path`: sets `isEnabled = false` on **every enabled policy whose `scope.surface` is not `connector`**. A scope with no `surface` counts as the removed `/v1/call` path, so it is disabled too; only a policy with no `scope` object at all stays enabled. Databases from before the baseline mostly hold such policies, so this can disable most or all of them (the rows stay, for history). It also drops `TestScenario` with its rows.
- `20261126120000_remove_agent_keys` and `20261127120000_remove_tenant_api_keys`: drop `AgentKey`, `Nonce`, `RequestNonce` and `TenantApiKey`, with their rows.

## How this is tested

[`gateway/src/db/legacyBaseline.db.test.ts`](../gateway/src/db/legacyBaseline.db.test.ts) builds a scratch database for each version above by replaying the migrations that existed then (so there is no `_prisma_migrations`, as after a `db push`), and adds representative rows, including a policy with two enabled versions, a policy for the removed `/v1/call` path and, in versions 1 and 2, assistant conversations. It runs the check, runs the printed `RUN:` commands with the real Prisma CLI, and then asserts that `migrate status` is clean, `migrate diff` finds no difference, `legacy-baseline-verify.sql` reports every trigger, index and constraint, and the rows are intact. It also covers a database where `prisma db push` was run after `0_init` was marked (the check must stop, not print a plan). It also checks that the check prints `STOP:` and nothing to run for an empty database, one older than the baseline, one that is ahead of it, and one whose history is wrong; that a database where the old README's list failed halfway is finished by the plan; and that plain `migrate deploy` on a legacy database is refused with `P3005` and changes no data. It runs with the other database tests when `TEST_DATABASE_URL` is set (CI sets it).
