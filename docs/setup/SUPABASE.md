# Connect Supabase

Gatepoint lets agents read your Supabase schema and run SQL on your projects. Each query is read by the gateway itself before it runs: reads run, writes ask a person first, and schema changes or deleting every row of a table are blocked, until you change the rules on the Permissions page.

People connect Supabase through a **Supabase OAuth app** that you create once per Gatepoint server. Each person picks one organization (and the projects in it) on Supabase's consent screen. The gateway keeps their token in the credential vault and makes the Supabase calls itself. Agents never see the token.

This is a step for a person with a Supabase account. Coding agents: stop here and ask the human to do it. Don't create the app or enter its credentials yourself.

## Never give an agent a project key

Supabase projects also have API keys. Gatepoint does not ask for them, and you should never hand one to an agent directly, through Gatepoint or otherwise:

- The **`service_role`** key, and the newer **`sb_secret_...`** secret keys, **bypass Row Level Security**. Anyone holding one can read and change every row of every table in the project. Supabase says to keep them out of browsers, shipped apps and source control. An agent's context is no safer than any of those.
- The `anon` and `sb_publishable_...` keys respect Row Level Security, but they reach only the REST API (one statement per request, no arbitrary SQL), so they are not what an agent querying your data needs either.

Gatepoint's Supabase connection is an OAuth grant on the Management API instead. You choose what the app may do when you create it, and every query still goes through your rules.

## 1. Create the OAuth app

In the Supabase dashboard, open your organization's **Settings → OAuth Apps** and choose **Add application**.

| Field                       | Value                                                                                                                                                                                           |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                        | Any name, e.g. `Gatepoint (acme)`. People see it on the consent screen.                                                                                                                         |
| Website URL                 | Your Gatepoint web UI, e.g. `https://gatepoint.example.com`.                                                                                                                                    |
| Authorization callback URLs | `<PUBLIC_BASE_URL>/v1/connections/supabase/callback`, e.g. `https://gatepoint.example.com/v1/connections/supabase/callback`. Locally: `http://localhost:3000/v1/connections/supabase/callback`. |
| Scopes                      | **Projects: read**, **Database: read**, **Database: write**, **Environment: read**. Nothing else.                                                                                               |

What each scope is for:

| Scope              | Used by                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `projects:read`    | `list_projects`, and finding which project a query names.                                                    |
| `database:read`    | `list_tables` and `describe_table`, which read the catalog as Supabase's read-only database user.            |
| `database:write`   | `run_query`. A query that holds only `SELECT` statements is sent read-only, so the database refuses a write. |
| `environment:read` | `run_query`: telling a preview branch from a production project.                                             |

Without `database:write`, people can still connect and browse the schema; `run_query` stays hidden. If Supabase reports no scope at all for a grant, the connect is refused.

Save the app and copy its **Client ID** and **Client secret**.

## 2. Give Gatepoint the app's values

Either in the dashboard, **Connections → Gateway setup → Supabase** (as the instance admin), or in the gateway's environment:

```sh
SUPABASE_CLIENT_ID=<client id>
SUPABASE_CLIENT_SECRET=<client secret>
```

Optional settings (defaults in brackets):

| Variable                      | What it sets                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `SUPABASE_API_URL`            | The Management API (`https://api.supabase.com`). OAuth endpoints are under it.             |
| `SUPABASE_MAX_ROWS`           | The most rows `run_query` returns (1000; at most 100000).                                  |
| `SUPABASE_MAX_RESULT_BYTES`   | The most bytes of rows, as JSON, `run_query` returns (1 MiB).                              |
| `SUPABASE_MAX_RESPONSE_BYTES` | The most bytes read from one Supabase answer; a larger one fails (16 MiB; at most 64 MiB). |
| `SUPABASE_TIMEOUT_MS`         | How long one Supabase request may take (30000).                                            |
| `SUPABASE_REDIRECT_URI`       | The callback, if it is not under `PUBLIC_BASE_URL`.                                        |

## 3. Connect

People choose **Connect** on the Supabase card under **Connections**, then pick the organization and projects on Supabase's consent screen. The connection is named after the organization, read from the projects it was granted (`GET /v1/projects`); Gatepoint never asks Supabase who the person is, since an OAuth app's token cannot read the profile.

If connecting says Supabase "didn't give Gatepoint a permission it needs", the grant lacks **Projects: read**: Supabase answers 403 to the project list without it. Check that the OAuth app has **Projects: read** saved. Scopes added after someone first authorized the app don't reach their old grant, so remove Gatepoint under your organization's **OAuth Apps → Authorized apps** and connect again. If it says Gatepoint "couldn't confirm which Supabase account this is", the gateway's log line `Supabase connection refused` gives the reason: what Supabase answered to `GET /v1/projects`, and the scopes and projects the grant holds. Most often the grant holds no project (pick the organization's projects on the consent screen, or create one first).

## What agents can do

| Tool                      | What it does                                                                                      | Default                    |
| ------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------- |
| `supabase_list_projects`  | The granted projects: ref, name, region, status.                                                  | Allow                      |
| `supabase_list_tables`    | Tables, views and materialized views in the named schemas (`public` by default), with RLS status. | Allow                      |
| `supabase_describe_table` | One table's columns, types, defaults and primary key.                                             | Allow                      |
| `supabase_run_query`      | Runs SQL and returns the rows as JSON.                                                            | Depends on the SQL (below) |

Results are capped by `SUPABASE_MAX_ROWS` and `SUPABASE_MAX_RESULT_BYTES`; when anything is left out, the result says `truncated: true` and why. A single `SELECT` gets the row limit put around it, so the database never sends more than that.

## How a query is judged

The gateway parses the SQL with [libpg-query](https://github.com/constructive-io/libpg-query-node), which is PostgreSQL's own parser (PostgreSQL 18) compiled to WebAssembly. A hand-written SQL grammar can read a statement differently from the server that runs it, and that gap is what someone probing a rule would look for. With the server's own grammar, what is judged is what Postgres runs. SQL the parser refuses is refused outright, with the parser's reason, and nothing is sent.

From the parse tree, never from the agent, the gateway derives these facts, which the Permissions page offers as conditions:

| Fact                                                          | Meaning                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `statement_types`                                             | Every kind of statement, nested ones included: `select`, `insert`, `update`, `delete`, `ddl` or `other`. A `DELETE` inside a `WITH` clause, or the statement `EXPLAIN ANALYZE` runs, counts.                                                                                                     |
| `risk_tier`                                                   | `READ`, `WRITE` or `DESTRUCTIVE` (a delete or DDL).                                                                                                                                                                                                                                              |
| `is_multi_statement`, `statement_count`                       | Whether the text holds more than one statement.                                                                                                                                                                                                                                                  |
| `tables`, `schemas`                                           | Tables it names, as `schema.table` (an unqualified name is `public`'s).                                                                                                                                                                                                                          |
| `has_where`, `deletes_without_where`, `updates_without_where` | Whether every `UPDATE` and `DELETE` has a `WHERE`. A `MERGE` has none.                                                                                                                                                                                                                           |
| `calls_side_effect_function`                                  | It calls a function that does more than compute: `pg_sleep`, advisory locks, `nextval`, `pg_terminate_backend`, `dblink`, `net.http_post`, functions that run SQL given as text (`query_to_xml`), and others. Matched by the function's own name in any schema, so `extensions.http_get` counts. |
| `is_read_only`                                                | Only `SELECT`s and no such function.                                                                                                                                                                                                                                                             |
| `project_ref`, `is_branch`                                    | The project, and whether Supabase lists it as a preview branch (a project it can't place counts as production).                                                                                                                                                                                  |
| `row_limit`                                                   | The most rows it returns.                                                                                                                                                                                                                                                                        |

`ddl` is anything that changes the schema, privileges or server: `CREATE`, `ALTER`, `DROP`, `TRUNCATE`, `GRANT`, `SELECT ... INTO`, and any statement kind the gateway doesn't know yet. `other` is the rest: transaction control, `SET`, `COPY`, `LOCK`, `VACUUM`, and `DO` blocks and `CALL`, which run code already in the database.

Every workspace starts with these rows on `run_query`'s **All agents** cell, which is Allow:

| Rows                                                                                                                                                                                                          | Effect |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| An `insert`, `update`, `delete` or `other` statement; several statements; a side-effect function (including one that runs SQL given as text, such as `query_to_xml`); a table in the `auth` or `vault` schema | Ask    |
| A `ddl` statement; a `DELETE` with no `WHERE`                                                                                                                                                                 | Block  |

When rows disagree, the strictest wins. They are ordinary rows: change or remove any of them on the Permissions page. Presets there add more, such as **Read only**, **Ask before using production**, **Never these tables** and **Only these projects**.

What the facts cannot see: what a view or function does inside (a view is a table name here), and which rows a `WHERE` matches. A function the list above does not name (one of your own, or `vault.create_secret`) counts as a plain `SELECT`: it is sent read-only, so the database refuses a write, but the tables it reads are not in `tables` or `schemas`. Supabase does not document which database role the Management API's SQL runs as, so assume Row Level Security does not apply to it: the rules above, and the scopes you gave the app, are what stand between an agent and your data.
