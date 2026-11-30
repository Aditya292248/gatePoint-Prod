// docs/legacy-database-recovery.md against real databases: for each legacy schema version it
// builds a scratch database the way `prisma db push` left it (the schema of the migrations that
// existed then, no _prisma_migrations), adds representative rows, runs prisma/legacy-baseline-check.sql,
// runs the `RUN:` commands it prints with the real Prisma CLI, and checks that `migrate status`
// is clean, the schema matches schema.prisma and the rows survived.
//
// Negative cases: the check prints STOP and no RUN line (so nothing is marked) for an empty
// database, one older than the baseline, one that is ahead of it, one whose history records a
// migration that is not in the schema, and one with a failed migration; plain `migrate deploy`
// on a legacy database is refused with P3005 and changes no data; and marking a migration the
// database does not have (the mistake the check exists to prevent) fails `migrate deploy` later when
// its change is a column, and succeeds silently, invisible to `migrate status` and `migrate diff`, when it is a
// partial index.
//
// Needs a Postgres where the test user may CREATE DATABASE (TEST_DATABASE_URL); the scratch
// databases are dropped afterwards. The Prisma CLI runs against them, never against the test database.
import { execFile } from "child_process";
import { randomBytes } from "crypto";
import { readdirSync, readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { useTestDatabase } from "../test/db";

const testDatabaseUrl = useTestDatabase();

const gatewayDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const migrationsDir = path.join(gatewayDir, "prisma", "migrations");
const checkSql = readFileSync(path.join(gatewayDir, "prisma", "legacy-baseline-check.sql"), "utf8");
const verifySql = readFileSync(path.join(gatewayDir, "prisma", "legacy-baseline-verify.sql"), "utf8");
const prismaCli = path.join(gatewayDir, "node_modules", "prisma", "build", "index.js");
const migrationCount = readdirSync(migrationsDir).filter((n) => n !== "migration_lock.toml").length;

const BASELINE = "0_init";
const POLICY_METADATA = "20240919120000_policy_metadata";
const APPROVAL_DECIDED_BY = "20261102120000_approval_decided_by";
const SINGLE_ENABLED = "20261103120000_policy_single_enabled_version";
const DROP_ASSISTANT = "20261104120000_drop_dashboard_assistant";

type Version = "v0" | "v1" | "v2" | "v3" | "v3docker";

const run = randomBytes(3).toString("hex");
const dbName = (label: string) => `legacy_${label}_${run}`;
const scratch = [
  "v0",
  "pushed",
  "silentverify",
  "v1",
  "v2",
  "v3",
  "v3docker",
  "empty",
  "older",
  "ahead",
  "recorded",
  "extra",
  "failed",
  "wrongmark",
  "silentmark",
  "plain",
];

function urlFor(name: string): string {
  const u = new URL(testDatabaseUrl!);
  u.pathname = `/${name}`;
  return u.toString();
}

function sqlOf(migration: string): string {
  return readFileSync(path.join(migrationsDir, migration, "migration.sql"), "utf8");
}

async function withClient<T>(name: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: urlFor(name) });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function prisma(args: string[], name: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [prismaCli, ...args],
      { cwd: gatewayDir, env: { ...process.env, DATABASE_URL: urlFor(name) }, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, out: `${stdout}${stderr}` });
      },
    );
  });
}

/** The schema `prisma db push` left at that version: 0_init plus what the later migrations changed. */
const SCHEMA_AT: Record<Version, string[]> = {
  v0: [BASELINE],
  v1: [BASELINE, POLICY_METADATA],
  v2: [BASELINE, POLICY_METADATA, APPROVAL_DECIDED_BY],
  v3: [BASELINE, POLICY_METADATA, APPROVAL_DECIDED_BY, DROP_ASSISTANT],
  v3docker: [BASELINE, POLICY_METADATA, APPROVAL_DECIDED_BY, DROP_ASSISTANT],
};

const SEED = `
INSERT INTO "Tenant"(id, name) VALUES ('t1', 'Acme'), ('t2', 'Globex');
INSERT INTO "PortalUser"(id, email, "passwordHash") VALUES ('u1', 'a@acme.test', 'x'), ('u2', 'b@globex.test', 'x');
INSERT INTO "TenantMembership"(id, "tenantId", "userId", role) VALUES ('m1', 't1', 'u1', 'ADMIN'), ('m2', 't2', 'u2', 'ADMIN');
INSERT INTO "Agent"(id, "tenantId", name, slug) VALUES ('a1', 't1', 'Inbox agent', 'inbox'), ('a2', 't2', 'Other', 'other');
INSERT INTO "ToolCall"(id, "tenantId", "agentId", "toolId", args, status) VALUES
  ('c1', 't1', 'a1', 'gmail.send', '{"to":"x"}', 'SUCCEEDED'), ('c2', 't1', 'a1', 'gmail.send', '{}', 'PENDING');
INSERT INTO "Approval"(id, "tenantId", "agentId", "toolCallId", "toolId", kind, status, "updatedAt")
  VALUES ('ap1', 't1', 'a1', 'c2', 'gmail.send', 'PRE_EXECUTION', 'PENDING', now());
INSERT INTO "TestScenario"(id, "tenantId", "agentId", name, description, phase, "mockData", "expectedEffect", "updatedAt")
  VALUES ('ts1', 't1', 'a1', 's', 'd', 'pre', '{}', 'allow', now());
`;

// Two enabled versions of one policy (allowed before 20261103120000), a policy for the removed
// /v1/call path (disabled by 20261117090000), and another tenant's policy that must not change.
const POLICY_SEED = `
INSERT INTO "Policy"(id, "tenantId", "agentId", version, "isEnabled", "policyJson", "policyIdentifier", name, "updatedAt") VALUES
  ('p1', 't1', 'a1', 1, true, '{"scope":{"surface":"connector"},"rules":[]}', 'gmail', 'Gmail v1', now()),
  ('p3', 't1', 'a1', 3, true, '{"scope":{"surface":"connector"},"rules":[]}', 'gmail', 'Gmail v3', now()),
  ('p2', 't1', 'a1', 1, true, '{"scope":{"surface":"legacy"},"rules":[]}', 'old-call', 'Old call', now()),
  ('p4', 't2', 'a2', 1, true, '{"scope":{"surface":"connector"},"rules":[]}', 'gmail', 'Globex Gmail', now());
`;

// Before 20240919120000 a policy had none of the metadata columns.
const POLICY_SEED_V0 = `
INSERT INTO "Policy"(id, "tenantId", "agentId", version, "isEnabled", "policyJson") VALUES
  ('p1', 't1', 'a1', 1, true, '{"scope":{"surface":"connector"},"rules":[]}'),
  ('p4', 't2', 'a2', 1, true, '{"scope":{"surface":"connector"},"rules":[]}');
`;

const ASSISTANT_SEED = `
INSERT INTO "DashboardAssistantConversation"(id, "updatedAt", title) VALUES ('conv1', now(), 'hello');
INSERT INTO "DashboardAssistantMessage"(id, "conversationId", role, content) VALUES ('msg1', 'conv1', 'user', 'hi');
`;

async function buildLegacy(name: string, version: Version): Promise<void> {
  await withClient(name, async (c) => {
    for (const migration of SCHEMA_AT[version]) await c.query(sqlOf(migration));
    if (version !== "v0") {
      // db push never put the database default on "updatedAt" that 20240919120000 did.
      await c.query('ALTER TABLE "Policy" ALTER COLUMN "updatedAt" DROP DEFAULT');
    }
    await c.query(SEED);
    await c.query(version === "v0" ? POLICY_SEED_V0 : POLICY_SEED);
    if (version === "v0" || version === "v1" || version === "v2") await c.query(ASSISTANT_SEED);
    // The old Docker image added the partial unique index itself, after db push.
    if (version === "v3docker") await c.query(sqlOf(SINGLE_ENABLED));
  });
}

async function check(name: string): Promise<string[]> {
  return withClient(name, async (c) => {
    const res = await c.query<{ line: string }>(checkSql);
    return res.rows.map((r) => r.line);
  });
}

/** The commands the check printed, as arguments to the Prisma CLI. */
function commands(lines: string[]): string[][] {
  return lines.filter((l) => l.startsWith("RUN: prisma ")).map((l) => l.slice("RUN: prisma ".length).split(" "));
}

const stops = (lines: string[]) => lines.filter((l) => l.startsWith("STOP:"));

/** prisma/legacy-baseline-verify.sql: OK lines when the raw-SQL objects of the migrations are there, MISSING lines otherwise. */
async function verify(name: string): Promise<string[]> {
  return withClient(name, async (c) => {
    const res = await c.query<{ line: string }>(verifySql);
    return res.rows.map((r) => r.line);
  });
}

async function createHistoryTable(name: string): Promise<void> {
  await withClient(name, (c) =>
    c.query(`CREATE TABLE _prisma_migrations (
        id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL,
        logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0)`),
  );
}

async function rowChecks(name: string) {
  return withClient(name, async (c) => {
    const one = async (sql: string) => (await c.query(sql)).rows;
    return {
      counts: (
        await one(`SELECT (SELECT count(*) FROM "Tenant")::int AS tenants, (SELECT count(*) FROM "PortalUser")::int AS users,
                          (SELECT count(*) FROM "Agent")::int AS agents, (SELECT count(*) FROM "Policy")::int AS policies,
                          (SELECT count(*) FROM "ToolCall")::int AS tool_calls, (SELECT count(*) FROM "Approval")::int AS approvals`)
      )[0],
      enabled: Object.fromEntries((await one('SELECT id, "isEnabled" FROM "Policy"')).map((r) => [r.id, r.isEnabled])),
      approvalStatus: (await one("SELECT status FROM \"Approval\" WHERE id = 'ap1'"))[0]?.status,
      toolCalls: (await one('SELECT id, status::text AS status FROM "ToolCall" ORDER BY id')).map(
        (r) => `${r.id}:${r.status}`,
      ),
      finished: (await one("SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL"))[0].n,
      leftovers: (
        await one(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()
                   AND table_name IN ('DashboardAssistantConversation', 'DashboardAssistantMessage', 'TestScenario',
                                      'AgentKey', 'Nonce', 'RequestNonce', 'TenantApiKey')`)
      ).map((r) => r.table_name),
    };
  });
}

describe.skipIf(!testDatabaseUrl)("legacy database baseline (docs/legacy-database-recovery.md)", () => {
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: testDatabaseUrl });
    await admin.connect();
    try {
      // One at a time: concurrent CREATE DATABASE calls contend for the template database.
      for (const label of scratch) await admin.query(`CREATE DATABASE "${dbName(label)}"`);
    } finally {
      await admin.end();
    }
  }, 60_000);

  afterAll(async () => {
    const admin = new pg.Client({ connectionString: testDatabaseUrl });
    await admin.connect();
    try {
      for (const label of scratch) await admin.query(`DROP DATABASE IF EXISTS "${dbName(label)}" WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  }, 60_000);

  const marked: Record<Version, string[]> = {
    v0: [BASELINE],
    v1: [BASELINE, POLICY_METADATA],
    v2: [BASELINE, POLICY_METADATA, APPROVAL_DECIDED_BY],
    v3: [BASELINE, POLICY_METADATA, APPROVAL_DECIDED_BY, DROP_ASSISTANT],
    v3docker: [BASELINE, POLICY_METADATA, APPROVAL_DECIDED_BY, SINGLE_ENABLED, DROP_ASSISTANT],
  };

  for (const version of ["v0", "v1", "v2", "v3", "v3docker"] as const) {
    it.concurrent(
      `${version}: the printed plan baselines it, keeps the rows and leaves the schema matching schema.prisma`,
      async () => {
        const name = dbName(version);
        await buildLegacy(name, version);

        const lines = await check(name);
        expect(stops(lines)).toEqual([]);
        // 20261117090000 disables every enabled policy whose scope.surface is not "connector": the check says how many.
        const toDisable = version === "v0" ? 0 : 1;
        expect(lines.join("\n")).toContain(`will run and disable ${toDisable} enabled polic`);
        const plan = commands(lines);
        // Exactly the migrations that version already has are marked, in order, then deploy and status.
        expect(plan).toEqual([
          ...marked[version].map((m) => ["migrate", "resolve", "--applied", m]),
          ["migrate", "deploy"],
          ["migrate", "status"],
        ]);

        for (const args of plan) {
          const res = await prisma(args, name);
          expect(res.code, `prisma ${args.join(" ")}:\n${res.out}`).toBe(0);
          if (args[1] === "status") expect(res.out).toContain("Database schema is up to date!");
        }

        const diff = await prisma(
          [
            "migrate",
            "diff",
            "--from-url",
            urlFor(name),
            "--to-schema-datamodel",
            "prisma/schema.prisma",
            "--exit-code",
          ],
          name,
        );
        expect(diff.code, diff.out).toBe(0);

        const after = await rowChecks(name);
        const policies = version === "v0" ? 2 : 4;
        expect(after.counts).toEqual({ tenants: 2, users: 2, agents: 2, policies, tool_calls: 2, approvals: 1 });
        // 20261103120000 kept the highest enabled version, 20261117090000 disabled the /v1/call policy.
        expect(after.enabled).toEqual(
          version === "v0" ? { p1: true, p4: true } : { p1: false, p2: false, p3: true, p4: true },
        );
        // The triggers, indexes and constraints that only the migrations create are all there.
        const verified = await verify(name);
        expect(verified.length).toBeGreaterThan(0);
        expect(verified.filter((l) => !l.startsWith("OK:"))).toEqual([]);
        expect(after.approvalStatus).toBe("PENDING");
        expect(after.toolCalls).toEqual(["c1:SUCCEEDED", "c2:PENDING"]);
        expect(after.finished).toBe(migrationCount);
        // The tables the documented migrations drop are gone; nothing else is.
        expect(after.leftovers).toEqual([]);

        // On the finished database the check has nothing to do: its history is already past the baseline.
        const again = await check(name);
        expect(commands(again)).toEqual([]);
        expect(stops(again).join("\n")).toContain("already past the baseline");
      },
      240_000,
    );
  }

  it.concurrent(
    "a database where an earlier attempt marked 0_init and failed on the existing index is finished by the plan",
    async () => {
      // The old README: mark four migrations, deploy. On a Docker-built database that fails on
      // 20261103120000 because the index is already there, leaving 0_init recorded and that migration failed.
      const second = dbName("failed");
      await buildLegacy(second, "v3docker");
      for (const m of [BASELINE, POLICY_METADATA, APPROVAL_DECIDED_BY, DROP_ASSISTANT]) {
        expect((await prisma(["migrate", "resolve", "--applied", m], second)).code).toBe(0);
      }
      const failed = await prisma(["migrate", "deploy"], second);
      expect(failed.code).not.toBe(0);
      expect(failed.out).toContain("already exists");

      // A failed migration is reported, not guessed at: roll it back, as the STOP line says.
      const stopped = await check(second);
      expect(stops(stopped).join("\n")).toContain(SINGLE_ENABLED);
      expect(commands(stopped)).toEqual([]);
      // Only --rolled-back is offered for a failed migration: --applied would record work that was rolled back
      // (for 20261123120000 that means the append-only triggers of DecisionLog are never created).
      expect(stops(stopped).join("\n")).toContain("--rolled-back");
      expect(stops(stopped).join("\n")).not.toContain("resolve --applied");
      expect((await prisma(["migrate", "resolve", "--rolled-back", SINGLE_ENABLED], second)).code).toBe(0);

      const lines = await check(second);
      expect(stops(lines)).toEqual([]);
      for (const args of commands(lines)) {
        const res = await prisma(args, second);
        expect(res.code, `prisma ${args.join(" ")}:\n${res.out}`).toBe(0);
      }
      expect((await rowChecks(second)).counts.policies).toBe(4);
      expect((await verify(second)).filter((l) => !l.startsWith("OK:"))).toEqual([]);
    },
    240_000,
  );

  it("stops, and prints nothing to run, on an empty database", async () => {
    const lines = await check(dbName("empty"));
    expect(commands(lines)).toEqual([]);
    expect(stops(lines).join("\n")).toContain("no Gatepoint tables");
  });

  it("stops on a database older than the baseline instead of marking 0_init", async () => {
    const name = dbName("older");
    await buildLegacy(name, "v3");
    await withClient(name, (c) => c.query('DROP TABLE "AuditLog"'));
    const lines = await check(name);
    expect(commands(lines)).toEqual([]);
    expect(stops(lines).join("\n")).toContain('the "AuditLog" table of the baseline is missing');
  });

  it("stops on a database that is ahead of the baseline (pushed from a newer checkout)", async () => {
    const name = dbName("ahead");
    await buildLegacy(name, "v3");
    await withClient(name, (c) => c.query('CREATE TABLE "VaultedCredential" (id text PRIMARY KEY)'));
    const lines = await check(name);
    expect(commands(lines)).toEqual([]);
    expect(stops(lines).join("\n")).toContain('the table "VaultedCredential" is not in the baseline');
  });

  it("stops when the history records a migration whose change is not in the database", async () => {
    const name = dbName("recorded");
    await buildLegacy(name, "v1"); // no Approval.decidedByUserId
    await createHistoryTable(name);
    await withClient(name, async (c) => {
      await c.query(
        "INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name) VALUES ('1', 'x', now(), $1)",
        [APPROVAL_DECIDED_BY],
      );
    });
    const lines = await check(name);
    expect(commands(lines)).toEqual([]);
    expect(stops(lines).join("\n")).toContain(
      `${APPROVAL_DECIDED_BY} is recorded as applied but its change is not in the database`,
    );
  });

  it("stops when a migration newer than the baseline is recorded without 0_init (marked by hand, never run)", async () => {
    const name = dbName("extra");
    await buildLegacy(name, "v3");
    await createHistoryTable(name);
    await withClient(name, async (c) => {
      await c.query(
        "INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name) VALUES ('1', 'x', now(), '20261109120000_vaulted_credential')",
      );
    });
    const lines = await check(name);
    expect(commands(lines)).toEqual([]);
    expect(stops(lines).join("\n")).toContain(
      "20261109120000_vaulted_credential is recorded as applied but 0_init is not",
    );
  });

  it("stops on the database the old README produces: 0_init recorded, then `db push` to catch up (tables with no triggers)", async () => {
    const name = dbName("pushed");
    await buildLegacy(name, "v3");
    // The old README: mark four migrations, "if the database is behind schema.prisma, run db push once first".
    for (const m of [BASELINE, POLICY_METADATA, APPROVAL_DECIDED_BY, DROP_ASSISTANT]) {
      expect((await prisma(["migrate", "resolve", "--applied", m], name)).code).toBe(0);
    }
    const push = await prisma(["db", "push", "--skip-generate", "--accept-data-loss"], name);
    expect(push.code, push.out).toBe(0);
    // db push made the new tables but not what only the migrations create.
    const triggers = await withClient(name, (c) =>
      c.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'DecisionLog_append_only'"),
    );
    expect(triggers.rows[0].n).toBe(0);
    expect((await verify(name)).filter((l) => l.startsWith("MISSING:")).length).toBeGreaterThan(0);

    const lines = await check(name);
    expect(commands(lines)).toEqual([]);
    expect(stops(lines).join("\n")).toContain('the table "DecisionLog" is not in the baseline');
    // And the migrations cannot be run on it either.
    expect((await prisma(["migrate", "deploy"], name)).code).not.toBe(0);
  }, 240_000);

  it("the verify file reports a missing index and a missing trigger", async () => {
    const name = dbName("silentverify");
    await buildLegacy(name, "v3");
    for (const m of marked.v3docker) {
      expect((await prisma(["migrate", "resolve", "--applied", m], name)).code).toBe(0);
    }
    expect((await prisma(["migrate", "deploy"], name)).code).toBe(0);
    await withClient(name, async (c) => {
      await c.query('DROP TRIGGER "DecisionLog_append_only" ON "DecisionLog"');
    });
    const lines = await verify(name);
    const missing = lines.filter((l) => l.startsWith("MISSING:")).join("\n");
    expect(missing).toContain("Policy_tenantId_policyIdentifier_enabled_key");
    expect(missing).toContain("DecisionLog_append_only");
  }, 240_000);

  it("names only tables of 0_init and migrations that exist (the check cannot drift from them)", () => {
    const created = [...sqlOf(BASELINE).matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1]);
    const start = checkSql.indexOf("baseline(name) AS (");
    const listed = checkSql.slice(start, checkSql.indexOf("col AS (", start));
    const baselineTables = [...listed.matchAll(/\('(\w+)'\)/g)].map((m) => m[1]);
    const assistant = ["DashboardAssistantConversation", "DashboardAssistantMessage"];
    expect([...baselineTables].sort()).toEqual(created.filter((t) => !assistant.includes(t)).sort());

    const dirs = new Set(readdirSync(migrationsDir));
    const named = [...checkSql.matchAll(/'(\d{14}_\w+|0_init)'/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(5);
    for (const migration of named) expect(dirs.has(migration), migration).toBe(true);
  });

  it("plain `migrate deploy` on a legacy database is refused (P3005) and changes no data", async () => {
    const name = dbName("plain");
    await buildLegacy(name, "v3");
    const res = await prisma(["migrate", "deploy"], name);
    expect(res.code).not.toBe(0);
    expect(res.out).toContain("P3005");
    expect((await withClient(name, (c) => c.query('SELECT count(*)::int AS n FROM "Policy"'))).rows[0].n).toBe(4);
  }, 120_000);

  it("marking a migration whose change is a column the database lacks fails `migrate deploy` later, far from the cause", async () => {
    const name = dbName("wrongmark");
    await buildLegacy(name, "v1"); // no Approval.decidedByUserId
    // Version 2's list on a version 1 database: Prisma accepts every one of these.
    for (const m of [BASELINE, POLICY_METADATA, APPROVAL_DECIDED_BY]) {
      expect((await prisma(["migrate", "resolve", "--applied", m], name)).code).toBe(0);
    }
    const deploy = await prisma(["migrate", "deploy"], name);
    expect(deploy.code).not.toBe(0);
    expect(deploy.out).toContain("20261125120000_approval_hold"); // the first migration that reads the missing column
    expect(deploy.out).toContain('column "decidedAt" does not exist');
  }, 240_000);

  it("marking a migration whose change is a partial index succeeds silently, and neither status nor diff notices", async () => {
    const name = dbName("silentmark");
    await buildLegacy(name, "v3"); // no Policy_tenantId_policyIdentifier_enabled_key
    // The check leaves that migration to run, because the index is not there.
    const plan = commands(await check(name)).map((a) => a.join(" "));
    expect(plan).not.toContain(`migrate resolve --applied ${SINGLE_ENABLED}`);
    for (const m of marked.v3docker) {
      expect((await prisma(["migrate", "resolve", "--applied", m], name)).code).toBe(0);
    }
    expect((await prisma(["migrate", "deploy"], name)).code).toBe(0);
    expect((await prisma(["migrate", "status"], name)).out).toContain("Database schema is up to date!");
    const diff = await prisma(
      ["migrate", "diff", "--from-url", urlFor(name), "--to-schema-datamodel", "prisma/schema.prisma", "--exit-code"],
      name,
    );
    expect(diff.code, diff.out).toBe(0);
    // Yet the guarantee the migration exists for is gone: two enabled versions of one policy.
    const indexes = await withClient(name, (c) =>
      c.query("SELECT 1 FROM pg_indexes WHERE indexname = 'Policy_tenantId_policyIdentifier_enabled_key'"),
    );
    expect(indexes.rowCount).toBe(0);
  }, 240_000);
});
