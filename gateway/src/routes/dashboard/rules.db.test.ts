// The permission grid API against a real Postgres: risk-tier seeding, GET (VIEWER+), PUT (ADMIN),
// which compiles the cell and versions its policy in one transaction, and DELETE (ADMIN), which
// drops an agent's own cell so it follows the "*" row again. Negative cases: a VIEWER (and a
// REVIEWER) can neither PUT nor DELETE, tenant B can neither read nor write tenant A's cells, a
// cell whose policy was written as JSON is a 409, and seeding twice creates nothing.
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import { CONNECTORS, GMAIL_SCOPES } from "@gatepoint/connectors";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ROOT_TOKEN,
  cleanupTenants,
  seedTenant,
  useTestDatabase,
  writeHandWrittenPolicy,
  type SeededTenant,
} from "../../test/db";

const databaseUrl = useTestDatabase();

const GMAIL_ACTIONS = ["gmail.search_messages", "gmail.get_message", "gmail.create_draft", "gmail.forward"];
const GITHUB_ACTIONS = [
  "github.list_repos",
  "github.get_file",
  "github.search_issues",
  "github.create_issue",
  "github.comment_issue",
  "github.create_pull_request",
  "github.commit_file",
  "github.delete_branch",
];
// Every connector the gateway lists, in order. Gmail's and GitHub's actions are pinned above, and the
// tests below pin their defaults, verbs and dashboard entries by hand; the other connectors' are
// checked against their manifests' risk tiers with this table, written out here rather than imported.
const ACTIONS = CONNECTORS.flatMap((manifest) => manifest.actions.map((action) => action.id));

it("lists Gmail's and GitHub's actions first, as pinned", () => {
  expect(ACTIONS.slice(0, GMAIL_ACTIONS.length + GITHUB_ACTIONS.length)).toEqual([...GMAIL_ACTIONS, ...GITHUB_ACTIONS]);
});
const TIER_DEFAULT: Record<string, string> = { READ: "ALLOW", WRITE: "ASK", DESTRUCTIVE: "BLOCK" };
const TIER_OF = Object.fromEntries(
  CONNECTORS.flatMap((manifest) => manifest.actions.map((action) => [action.id, action.riskTier])),
);
const PINNED_CONNECTORS = new Set(["gmail", "github"]);
// Actions whose manifest declares its own default cell instead of its tier's: Supabase's run_query is
// Allow, with condition rows that ask before writes and block DDL and unfiltered deletes; its
// apply_migration is Ask, with a row that blocks unfiltered deletes.
const DECLARED_DEFAULT: Record<string, string> = { "supabase.run_query": "ALLOW", "supabase.apply_migration": "ASK" };
const DECLARED_ROW_COUNT: Record<string, number> = { "supabase.run_query": 9, "supabase.apply_migration": 1 };
const defaultOf = (actionId: string) => DECLARED_DEFAULT[actionId] ?? TIER_DEFAULT[TIER_OF[actionId]];

interface CellBody {
  agent_key: string;
  action_id: string;
  effect: string;
  source: string;
  custom: boolean;
  policy_version: number | null;
}

describe.skipIf(!databaseUrl)("permission grid API (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;
  let seedGridDefaults: typeof import("../../policies/gridCells").seedGridDefaults;
  let backfillGridDefaults: typeof import("../../policies/gridCells").backfillGridDefaults;
  let clearGridCell: typeof import("../../policies/gridCells").clearGridCell;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const cellOf = (body: { cells: CellBody[] }, agentKey: string, actionId: string) =>
    body.cells.find((cell) => cell.agent_key === agentKey && cell.action_id === actionId);
  const gridPolicies = (tenantId: string) =>
    prisma.policy.findMany({
      where: { tenantId, policyIdentifier: { startsWith: "grid:" } },
      orderBy: [{ policyIdentifier: "asc" }, { version: "asc" }],
      select: { policyIdentifier: true, version: true, isEnabled: true, policyJson: true },
    });

  beforeAll(async () => {
    const { createApp } = await import("../../app");
    app = createApp();
    ({ prisma } = await import("../../prisma"));
    ({ seedGridDefaults, backfillGridDefaults, clearGridCell } = await import("../../policies/gridCells"));
    a = await seedTenant(prisma, "grid-a");
    b = await seedTenant(prisma, "grid-b");
    for (const tenant of [a, b]) {
      await prisma.$transaction((tx) => seedGridDefaults(tx, tenant.tenantId));
    }
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId, b?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  describe("risk-tier defaults", () => {
    it("seeds one * cell and one compiled policy per action", async () => {
      const cells = await prisma.ruleGridCell.findMany({ where: { tenantId: a.tenantId } });
      const seeded = Object.fromEntries(cells.map((cell) => [cell.actionId, [cell.agentKey, cell.effect]]));
      expect(Object.keys(seeded).sort()).toEqual([...ACTIONS].sort());
      expect(seeded).toMatchObject({
        "gmail.search_messages": ["*", "ALLOW"],
        "gmail.get_message": ["*", "ALLOW"],
        "gmail.create_draft": ["*", "ASK"],
        "gmail.forward": ["*", "ASK"],
        // GitHub: reads run, every write asks first, deleting a branch is blocked.
        "github.list_repos": ["*", "ALLOW"],
        "github.get_file": ["*", "ALLOW"],
        "github.search_issues": ["*", "ALLOW"],
        "github.create_issue": ["*", "ASK"],
        "github.comment_issue": ["*", "ASK"],
        "github.create_pull_request": ["*", "ASK"],
        "github.commit_file": ["*", "ASK"],
        "github.delete_branch": ["*", "BLOCK"],
      });
      // Every other connector's actions start from their risk tier: read Allow, write Ask, destructive Block.
      for (const action of ACTIONS) expect(seeded[action], action).toEqual(["*", defaultOf(action)]);
      const policies = (await gridPolicies(a.tenantId)).map((p) => [p.policyIdentifier, p.version, p.isEnabled]);
      expect(policies.sort()).toEqual(ACTIONS.map((action) => [`grid:*:${action}`, 1, true]).sort());
    });

    it("is idempotent: seeding and the backfill again create nothing", async () => {
      const before = await gridPolicies(a.tenantId);

      expect(await prisma.$transaction((tx) => seedGridDefaults(tx, a.tenantId))).toBe(0);
      const result = await backfillGridDefaults(prisma, { tenantIds: [a.tenantId] });

      expect(result).toEqual({ tenants: 1, cellsCreated: 0, failedTenantIds: [] });
      expect(await prisma.ruleGridCell.count({ where: { tenantId: a.tenantId } })).toBe(ACTIONS.length);
      expect(await gridPolicies(a.tenantId)).toEqual(before);
    });

    it("backfills a tenant that has no cells yet, then nothing on the second run", async () => {
      const { tenantId } = await seedTenant(prisma, "grid-backfill");
      try {
        expect(await backfillGridDefaults(prisma, { tenantIds: [tenantId] })).toMatchObject({
          cellsCreated: ACTIONS.length,
        });
        expect(await backfillGridDefaults(prisma, { tenantIds: [tenantId] })).toMatchObject({ cellsCreated: 0 });
        expect(await prisma.policy.count({ where: { tenantId, policyIdentifier: { startsWith: "grid:" } } })).toBe(
          ACTIONS.length,
        );
      } finally {
        await cleanupTenants(prisma, [tenantId]);
      }
    });

    it("backfills the new connectors' actions on an existing workspace, leaving its own rules alone", async () => {
      // A workspace from before the other connectors were listed: only Gmail's and GitHub's cells,
      // with one rule its admin changed.
      const { tenantId } = await seedTenant(prisma, "grid-existing");
      try {
        await prisma.$transaction((tx) => seedGridDefaults(tx, tenantId));
        const added = ACTIONS.filter((action) => !PINNED_CONNECTORS.has(action.split(".")[0]));
        expect(added.length).toBeGreaterThan(50);
        await prisma.ruleGridCell.deleteMany({ where: { tenantId, actionId: { in: added } } });
        await prisma.policy.deleteMany({
          where: { tenantId, policyIdentifier: { in: added.map((action) => `grid:*:${action}`) } },
        });
        await prisma.ruleGridCell.updateMany({
          where: { tenantId, actionId: "gmail.forward" },
          data: { effect: "BLOCK" },
        });

        expect(await backfillGridDefaults(prisma, { tenantIds: [tenantId] })).toEqual({
          tenants: 1,
          cellsCreated: added.length,
          failedTenantIds: [],
        });

        const cells = await prisma.ruleGridCell.findMany({ where: { tenantId, agentKey: "*" } });
        const effects = Object.fromEntries(cells.map((cell) => [cell.actionId, cell.effect]));
        for (const action of added) expect(effects[action], action).toBe(defaultOf(action));
        expect(effects["notion.archive_page"]).toBe("BLOCK");
        expect(effects["outlook_mail.send"]).toBe("ASK");
        expect(effects["drive.search_files"]).toBe("ALLOW");
        // The admin's own change stays.
        expect(effects["gmail.forward"]).toBe("BLOCK");
        expect(
          await prisma.policy.count({
            where: { tenantId, isEnabled: true, policyIdentifier: { in: added.map((action) => `grid:*:${action}`) } },
          }),
        ).toBe(added.length);
      } finally {
        await cleanupTenants(prisma, [tenantId]);
      }
    });
  });

  describe("GET /v1/dashboard/rules", () => {
    it("lets a VIEWER read every agent x action cell", async () => {
      const response = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));

      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.actions.map((action: { id: string }) => action.id)).toEqual(ACTIONS);
      // Each connector describes itself from its manifest, so the dashboard needs no per-connector code.
      expect(response.body.connectors.slice(0, 2)).toEqual([
        {
          id: "gmail",
          name: "Gmail",
          description: expect.stringContaining("email"),
          verb_labels: { read: "Read email", create: "Create draft", send: "Forward email" },
          icon: "mail",
          status: null,
          connect: { provider: "google", path: "/v1/connections/google/start", available: expect.any(Boolean) },
        },
        {
          id: "github",
          name: "GitHub",
          description: expect.stringContaining("pull requests"),
          verb_labels: {
            read: "Read code and issues",
            create: "Open issues and PRs",
            send: "Commit files",
            delete: "Delete branches",
          },
          icon: "github",
          status: null,
          connect: { provider: "github", path: "/v1/connections/github/start", available: expect.any(Boolean) },
        },
      ]);
      // Every other connector is listed in CONNECTORS order, marked beta, with its own sign-in.
      const listed = response.body.connectors as Array<{
        id: string;
        status: string | null;
        connect: { path: string };
      }>;
      expect(listed.map((connector) => connector.id)).toEqual(CONNECTORS.map((manifest) => manifest.id));
      for (const manifest of CONNECTORS.filter((m) => !PINNED_CONNECTORS.has(m.id))) {
        expect(
          listed.find((connector) => connector.id === manifest.id),
          manifest.id,
        ).toEqual({
          id: manifest.id,
          name: manifest.name,
          description: manifest.description,
          verb_labels: manifest.verbLabels,
          icon: manifest.icon ?? "plug",
          status: "beta",
          connect: {
            provider: manifest.connect!.provider,
            path: `/v1/connections/${manifest.connect!.provider}/start`,
            available: expect.any(Boolean),
          },
        });
      }
      expect(response.body.actions.find((action: { id: string }) => action.id === "gmail.forward").scopes).toEqual([
        GMAIL_SCOPES.send,
        GMAIL_SCOPES.readonly,
      ]);
      expect(
        Object.fromEntries(
          response.body.actions.map((action: { id: string; verb: string }) => [action.id, action.verb]),
        ),
      ).toMatchObject({
        "gmail.search_messages": "read",
        "gmail.get_message": "read",
        "gmail.create_draft": "create",
        "gmail.forward": "send",
        "github.list_repos": "read",
        "github.get_file": "read",
        "github.search_issues": "read",
        "github.create_issue": "create",
        "github.comment_issue": "create",
        "github.create_pull_request": "create",
        "github.commit_file": "send",
        "github.delete_branch": "delete",
      });
      // Every action of every connector comes with its manifest's verb, tier default and description,
      // which the connector page shows.
      const served = new Map(
        (
          response.body.actions as Array<{ id: string; verb: string; description?: string; default_effect: string }>
        ).map((action) => [action.id, action]),
      );
      for (const action of CONNECTORS.flatMap((manifest) => manifest.actions)) {
        expect(served.get(action.id), action.id).toMatchObject({
          verb: action.verb,
          description: action.description,
          default_effect: defaultOf(action.id),
        });
        expect(
          (served.get(action.id) as { default_conditions?: unknown[] }).default_conditions,
          action.id,
        ).toHaveLength(DECLARED_ROW_COUNT[action.id] ?? 0);
      }
      // A VIEWER sees the grid but cannot change it.
      expect(response.body.can_edit).toBe(false);
      expect(response.body.agents.map((agent: { key: string }) => agent.key)).toEqual(
        expect.arrayContaining(["*", a.agentId, a.spareAgentId]),
      );
      expect(cellOf(response.body, "*", "gmail.forward")).toMatchObject({
        effect: "ASK",
        source: "cell",
        custom: false,
      });
      expect(cellOf(response.body, a.spareAgentId, "gmail.get_message")).toMatchObject({
        effect: "ALLOW",
        source: "inherited",
        policy_version: null,
      });
    });

    it("lists each action's condition fields with their operators, and the tenant's verified domains", async () => {
      await prisma.tenant.update({ where: { id: a.tenantId }, data: { verifiedDomains: ["acme.com"] } });
      const response = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));

      expect(response.body.organization_domains).toEqual(["acme.com"]);
      const forward = response.body.actions.find((action: { id: string }) => action.id === "gmail.forward");
      expect(forward.condition_fields).toEqual([
        {
          field: "derived.external_recipients",
          kind: "boolean",
          label: "Any recipient is outside my organization",
          false_label: "Every recipient is in my organization",
          format: null,
          operators: ["equals"],
        },
        {
          field: "derived.recipient_domains",
          kind: "domains",
          label: "Recipient domains",
          false_label: null,
          format: null,
          operators: ["any_domain_not_in", "any_domain_in"],
        },
        expect.objectContaining({ field: "derived.recipient_count", kind: "number" }),
        expect.objectContaining({ field: "args.note", kind: "text" }),
      ]);
      const read = response.body.actions.find((action: { id: string }) => action.id === "gmail.get_message");
      expect(read.condition_fields).toEqual([]);

      const other = await request(app).get("/v1/dashboard/rules").set(as(b.tokens.viewer));
      expect(other.body.organization_domains).toEqual([]);
    });

    it("says only ADMIN users can edit: not a REVIEWER, and not the root token", async () => {
      const canEdit = async (headers: Record<string, string>) =>
        (await request(app).get("/v1/dashboard/rules").set(headers).expect(200)).body.can_edit;

      expect(await canEdit(as(a.tokens.admin))).toBe(true);
      expect(await canEdit(as(a.tokens.pat))).toBe(true);
      expect(await canEdit(as(a.tokens.reviewer))).toBe(false);
      expect(await canEdit({ ...as(ROOT_TOKEN), "X-Gatepoint-Tenant": a.tenantId })).toBe(false);
    });

    it("never shows tenant A's agents or cells to tenant B", async () => {
      await request(app)
        .put(`/v1/dashboard/rules/${a.agentId}/gmail.create_draft`)
        .set(as(a.tokens.admin))
        .send({ effect: "BLOCK" })
        .expect(200);

      const response = await request(app).get("/v1/dashboard/rules").set(as(b.tokens.admin));
      const body = JSON.stringify(response.body);

      expect(response.status).toBe(200);
      for (const marker of [a.tenantId, a.agentId, a.spareAgentId, a.agentName]) {
        expect(body).not.toContain(marker);
      }
      expect(cellOf(response.body, "*", "gmail.create_draft")).toMatchObject({ effect: "ASK" });
    });
  });

  describe("PUT /v1/dashboard/rules/:agentKey/:actionId", () => {
    const external = { field: "derived.external_recipients", operator: "equals", value: true, effect: "ASK" };

    it("rejects a VIEWER with 403 insufficient_role and changes nothing", async () => {
      const before = await gridPolicies(a.tenantId);
      const response = await request(app)
        .put("/v1/dashboard/rules/*/gmail.forward")
        .set(as(a.tokens.viewer))
        .send({ effect: "ALLOW" });

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
      expect(await gridPolicies(a.tenantId)).toEqual(before);
      expect(
        await prisma.ruleGridCell.findUniqueOrThrow({
          where: {
            cellKey: {
              layer: "ADMIN",
              subjectType: "ORG",
              subjectId: "*",
              tenantId: a.tenantId,
              agentKey: "*",
              actionId: "gmail.forward",
            },
          },
        }),
      ).toMatchObject({ effect: "ASK" });
    });

    it("records the save as rule.changed in the decision log, in the same transaction", async () => {
      const logged = () =>
        prisma.decisionLog.findMany({
          where: { tenantId: b.tenantId, kind: "rule.changed" },
          orderBy: { seq: "asc" },
          select: { payload: true },
        });
      // Seeding the defaults is not a change anyone made, so it is not in the log.
      expect(await logged()).toEqual([]);

      const response = await request(app)
        .put("/v1/dashboard/rules/*/gmail.create_draft")
        .set(as(b.tokens.admin))
        .send({ effect: "BLOCK" });
      expect(response.status, JSON.stringify(response.body)).toBe(200);

      expect(await logged()).toEqual([
        {
          payload: expect.objectContaining({
            change: "updated",
            policyIdentifier: "grid:*:gmail.create_draft",
            oldVersion: 1,
            newVersion: 2,
            changedByUserId: b.userIds.admin,
            documentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          }),
        },
      ]);
    });

    it("rejects a REVIEWER with 403 insufficient_role", async () => {
      const response = await request(app)
        .put("/v1/dashboard/rules/*/gmail.forward")
        .set(as(a.tokens.reviewer))
        .send({ effect: "ALLOW" });
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
    });

    it("saves an agent's cell and compiles it into a new policy", async () => {
      const response = await request(app)
        .put(`/v1/dashboard/rules/${a.agentId}/gmail.forward`)
        .set(as(a.tokens.admin))
        .send({ effect: "ALLOW", conditions: [external] });

      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body).toMatchObject({
        cell: { agent_key: a.agentId, effect: "ALLOW", custom: false, policy_version: 1 },
        previous_version: null,
      });

      const policy = await prisma.policy.findFirstOrThrow({
        where: { tenantId: a.tenantId, policyIdentifier: `grid:${a.agentId}:gmail.forward`, isEnabled: true },
      });
      expect(policy).toMatchObject({ agentId: a.agentId, toolId: "gmail.forward", version: 1 });
      expect(policy.policyJson).toMatchObject({
        default_effect: "allow",
        rules: [{ match: [{ jsonpath: "$.derived.external_recipients", operator: "equals", value: true }] }],
      });

      const cell = await prisma.ruleGridCell.findUniqueOrThrow({
        where: {
          cellKey: {
            layer: "ADMIN",
            subjectType: "ORG",
            subjectId: "*",
            tenantId: a.tenantId,
            agentKey: a.agentId,
            actionId: "gmail.forward",
          },
        },
      });
      expect(cell).toMatchObject({ effect: "ALLOW", updatedByUserId: a.userIds.admin, custom: false });
    });

    it("versions the * row's policy: the old version is disabled", async () => {
      const response = await request(app)
        .put("/v1/dashboard/rules/*/gmail.forward")
        .set(as(a.tokens.pat))
        .send({ effect: "BLOCK" });

      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.previous_version).toBe(1);
      const versions = (await gridPolicies(a.tenantId)).filter((p) => p.policyIdentifier === "grid:*:gmail.forward");
      expect(versions.map((p) => [p.version, p.isEnabled])).toEqual([
        [1, false],
        [2, true],
      ]);
      expect(versions[1].policyJson).toMatchObject({ default_effect: "deny" });
    });

    it("does not let tenant B write tenant A's cells", async () => {
      const before = await gridPolicies(a.tenantId);

      const agentCell = await request(app)
        .put(`/v1/dashboard/rules/${a.agentId}/gmail.forward`)
        .set(as(b.tokens.admin))
        .send({ effect: "BLOCK" });
      expect(agentCell.status).toBe(404);
      expect(agentCell.body.error.code).toBe("agent_not_found");

      // B's * row is B's own: it never touches A's grid:*:gmail.get_message.
      await request(app)
        .put("/v1/dashboard/rules/*/gmail.get_message")
        .set(as(b.tokens.admin))
        .send({ effect: "BLOCK" })
        .expect(200);

      expect(await gridPolicies(a.tenantId)).toEqual(before);
      expect(
        await prisma.ruleGridCell.findUniqueOrThrow({
          where: {
            cellKey: {
              layer: "ADMIN",
              subjectType: "ORG",
              subjectId: "*",
              tenantId: a.tenantId,
              agentKey: "*",
              actionId: "gmail.get_message",
            },
          },
        }),
      ).toMatchObject({ effect: "ALLOW" });
    });

    it("answers 409 for a cell whose policy was edited as JSON", async () => {
      const policyId = "grid:*:gmail.search_messages";
      const current = await prisma.policy.findFirstOrThrow({
        where: { tenantId: a.tenantId, policyIdentifier: policyId, isEnabled: true },
      });
      const edited = { ...(current.policyJson as Record<string, unknown>), default_effect: "require_approval" };
      await writeHandWrittenPolicy(prisma, a.tenantId, edited);

      const response = await request(app)
        .put("/v1/dashboard/rules/*/gmail.search_messages")
        .set(as(a.tokens.admin))
        .send({ effect: "ALLOW" });
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("custom_policy");

      const grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
      expect(cellOf(grid.body, "*", "gmail.search_messages")).toMatchObject({ custom: true, effect: "ASK" });
      expect(
        (await gridPolicies(a.tenantId)).filter((p) => p.policyIdentifier === policyId && p.isEnabled),
      ).toMatchObject([{ version: 2, policyJson: { default_effect: "require_approval" } }]);
    });

    it("answers 409 for a grid policy created as JSON before its cell existed", async () => {
      const policyId = `grid:${a.spareAgentId}:gmail.forward`;
      await writeHandWrittenPolicy(prisma, a.tenantId, {
        policy_id: policyId,
        schema_version: "2024-05-01",
        name: "hand-written",
        scope: { tenant_id: a.tenantId, agent_id: a.spareAgentId, tool_id: "gmail.forward" },
        default_effect: "deny",
      });

      const response = await request(app)
        .put(`/v1/dashboard/rules/${a.spareAgentId}/gmail.forward`)
        .set(as(a.tokens.admin))
        .send({ effect: "ALLOW" });
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("custom_policy");

      const grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
      expect(cellOf(grid.body, a.spareAgentId, "gmail.forward")).toMatchObject({ custom: true, effect: "BLOCK" });
    });

    it("shows a hand-written policy that decides a cell as overridden_by", async () => {
      // seedTenant gave a.agentId an allow-all policy for every tool (agent + *), which is more
      // specific than the * row's grid:*:gmail.get_message, so it decides that cell.
      const grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
      expect(cellOf(grid.body, a.agentId, "gmail.get_message")).toMatchObject({
        effect: "ALLOW",
        source: "inherited",
        decided_by: a.policyIdentifier,
        overridden_by: a.policyIdentifier,
      });
      // The agent's own grid cell (agent + action) is more specific still.
      expect(cellOf(grid.body, a.agentId, "gmail.forward")).toMatchObject({
        decided_by: `grid:${a.agentId}:gmail.forward`,
        overridden_by: null,
      });
    });

    it("shows the * row's conditions on every agent as inherited_conditions", async () => {
      const condition = { field: "args.subject", operator: "prefix", value: "[secret]", effect: "BLOCK" };
      await request(app)
        .put("/v1/dashboard/rules/*/gmail.create_draft")
        .set(as(a.tokens.admin))
        .send({ effect: "ASK", conditions: [condition] })
        .expect(200);

      const grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
      expect(cellOf(grid.body, a.spareAgentId, "gmail.create_draft")).toMatchObject({
        effect: "ASK",
        source: "inherited",
        conditions: [],
        inherited_conditions: [condition],
      });
      expect(cellOf(grid.body, "*", "gmail.create_draft")).toMatchObject({
        conditions: [condition],
        inherited_conditions: [],
      });
    });

    it("flags a saved cell whose policy is no longer enabled, and saving it again restores it", async () => {
      await request(app)
        .put(`/v1/dashboard/rules/${a.spareAgentId}/gmail.get_message`)
        .set(as(a.tokens.admin))
        .send({ effect: "BLOCK" })
        .expect(200);
      await prisma.policy.updateMany({
        where: { tenantId: a.tenantId, policyIdentifier: `grid:${a.spareAgentId}:gmail.get_message` },
        data: { isEnabled: false },
      });

      let grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
      // The engine falls back to the * row (ALLOW), and GET says so instead of the stored BLOCK.
      expect(cellOf(grid.body, a.spareAgentId, "gmail.get_message")).toMatchObject({
        effect: "ALLOW",
        source: "cell",
        policy_missing: true,
        decided_by: "grid:*:gmail.get_message",
      });

      await request(app)
        .put(`/v1/dashboard/rules/${a.spareAgentId}/gmail.get_message`)
        .set(as(a.tokens.admin))
        .send({ effect: "BLOCK" })
        .expect(200);
      grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
      expect(cellOf(grid.body, a.spareAgentId, "gmail.get_message")).toMatchObject({
        effect: "BLOCK",
        policy_missing: false,
      });
    });

    it("deleting an agent removes its cells and disables its policies, so they never apply to other agents", async () => {
      const { randomUUID } = await import("crypto");
      const doomed = randomUUID();
      const bystander = randomUUID();
      await prisma.agent.create({ data: { id: doomed, tenantId: a.tenantId, name: "doomed" } });
      await prisma.agent.create({ data: { id: bystander, tenantId: a.tenantId, name: "bystander" } });
      await request(app)
        .put(`/v1/dashboard/rules/${doomed}/gmail.forward`)
        .set(as(a.tokens.admin))
        .send({
          effect: "ALLOW",
          conditions: [{ field: "args.note", operator: "contains", value: "x", effect: "ALLOW" }],
        })
        .expect(200);
      // Saved twice, so its version (2) would beat the * row's on a specificity tie.
      await request(app)
        .put(`/v1/dashboard/rules/${doomed}/gmail.forward`)
        .set(as(a.tokens.admin))
        .send({ effect: "ALLOW" })
        .expect(200);

      const deleted = await request(app).delete(`/v1/dashboard/agents/${doomed}`).set(as(a.tokens.admin));
      expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);

      expect(await prisma.ruleGridCell.count({ where: { tenantId: a.tenantId, agentKey: doomed } })).toBe(0);
      const leftovers = await prisma.policy.findMany({
        where: { tenantId: a.tenantId, policyIdentifier: `grid:${doomed}:gmail.forward` },
      });
      expect(leftovers.map((p) => [p.agentId, p.isEnabled])).toEqual([
        [null, false],
        [null, false],
      ]);

      // Every remaining agent is still governed by the * row (BLOCK since the versioning test).
      const grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
      expect(cellOf(grid.body, bystander, "gmail.forward")).toMatchObject({
        effect: "BLOCK",
        decided_by: "grid:*:gmail.forward",
      });
    });

    it.each([
      ["an unknown action", "*/gmail.delete_everything", { effect: "BLOCK" }, 404, "unknown_action"],
      [
        "an argument the action does not have",
        "*/gmail.forward",
        { effect: "ASK", conditions: [{ ...external, field: "args.amount" }] },
        400,
        "invalid_condition",
      ],
      [
        "a presence check (the builder never makes one)",
        "*/gmail.forward",
        { effect: "ASK", conditions: [{ field: "args.note", operator: "exists", effect: "ASK" }] },
        400,
        "invalid_condition",
      ],
      [
        "a fact the action does not derive",
        "*/gmail.forward",
        { effect: "ASK", conditions: [{ ...external, field: "derived.attachment_count", value: 0 }] },
        400,
        "invalid_condition",
      ],
      ["an invalid effect", "*/gmail.forward", { effect: "MAYBE" }, 400, undefined],
      ["an unknown body field", "*/gmail.forward", { effect: "ASK", custom: true }, 400, undefined],
    ])("refuses %s", async (_label, path, body, status, code) => {
      const response = await request(app).put(`/v1/dashboard/rules/${path}`).set(as(a.tokens.admin)).send(body);
      expect(response.status, JSON.stringify(response.body)).toBe(status);
      if (code) expect(response.body.error.code).toBe(code);
    });
  });

  describe("PUT validation of condition rows", () => {
    // Required negative case: a row the condition builder cannot produce is refused, and nothing
    // about the cell or its policy changes.
    it("rejects a condition the builder cannot make (a domain operator on the subject) and changes nothing", async () => {
      const before = await gridPolicies(a.tenantId);
      const cellBefore = await prisma.ruleGridCell.findUnique({
        where: {
          cellKey: {
            layer: "ADMIN",
            subjectType: "ORG",
            subjectId: "*",
            tenantId: a.tenantId,
            agentKey: "*",
            actionId: "gmail.create_draft",
          },
        },
      });

      const response = await request(app)
        .put("/v1/dashboard/rules/*/gmail.create_draft")
        .set(as(a.tokens.admin))
        .send({
          effect: "ALLOW",
          conditions: [{ field: "args.subject", operator: "any_domain_not_in", value: ["acme.com"], effect: "ASK" }],
        });

      expect(response.status, JSON.stringify(response.body)).toBe(400);
      expect(response.body.error.code).toBe("invalid_condition");
      expect(response.body.error.message).toMatch(/Subject/);
      expect(await gridPolicies(a.tenantId)).toEqual(before);
      const cellAfter = await prisma.ruleGridCell.findUnique({
        where: {
          cellKey: {
            layer: "ADMIN",
            subjectType: "ORG",
            subjectId: "*",
            tenantId: a.tenantId,
            agentKey: "*",
            actionId: "gmail.create_draft",
          },
        },
      });
      expect(cellAfter).toEqual(cellBefore);
    });

    it("saves the demo rule: Allow, but Ask me when any recipient is outside acme.com", async () => {
      const outside = {
        field: "derived.recipient_domains",
        operator: "any_domain_not_in",
        value: ["acme.com"],
        effect: "ASK",
      };
      const { randomUUID } = await import("crypto");
      const inboxAgent = randomUUID();
      await prisma.agent.create({ data: { id: inboxAgent, tenantId: a.tenantId, name: "inbox agent" } });
      const saved = await request(app)
        .put(`/v1/dashboard/rules/${inboxAgent}/gmail.forward`)
        .set(as(a.tokens.admin))
        .send({ effect: "ALLOW", conditions: [outside] });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body.cell.conditions).toEqual([outside]);

      const grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
      expect(cellOf(grid.body, inboxAgent, "gmail.forward")).toMatchObject({
        effect: "ALLOW",
        source: "cell",
        conditions: [outside],
      });
    });

    // Audit #7: list entries are stored one by one. An entry with commas, quotes or semicolons comes
    // back from GET exactly as saved, compiles to exactly those values, and saving the cell again with
    // another setting changed keeps it.
    it("keeps list entries with punctuation exactly, through save, load and a second save", async () => {
      const acme = {
        field: "args.note",
        operator: "contains_any",
        value: ["Acme, Inc.", 'say "hi"; then bye', "a,b;c\nd"],
        effect: "ALLOW",
      };
      const outside = { field: "derived.external_recipients", operator: "equals", value: true, effect: "ASK" };
      const { randomUUID } = await import("crypto");
      const agent = randomUUID();
      await prisma.agent.create({ data: { id: agent, tenantId: a.tenantId, name: "list agent" } });
      const put = (body: object) =>
        request(app).put(`/v1/dashboard/rules/${agent}/gmail.forward`).set(as(a.tokens.admin)).send(body);
      const load = async () => {
        const grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
        return cellOf(grid.body, agent, "gmail.forward") as unknown as CellBody & { conditions: unknown[] };
      };
      const compiledValues = async () => {
        const policies = await gridPolicies(a.tenantId);
        const enabled = policies.filter((p) => p.policyIdentifier === `grid:${agent}:gmail.forward` && p.isEnabled);
        expect(enabled).toHaveLength(1);
        const json = enabled[0].policyJson as { rules: Array<{ match: unknown[]; effect: string }> };
        return json.rules.map((rule) => [rule.match, rule.effect]);
      };
      const acmeRule = [[{ jsonpath: "$.args.note", operator: "contains_any", values: acme.value }], "allow"];

      expect((await put({ effect: "BLOCK", conditions: [acme, outside] })).status).toBe(200);
      const loaded = await load();
      expect(loaded.conditions).toEqual([acme, outside]);
      expect(await compiledValues()).toContainEqual(acmeRule);

      // Save what was loaded with the rule and the other row's effect changed.
      const again = await put({ effect: "ASK", conditions: [loaded.conditions[0], { ...outside, effect: "ALLOW" }] });
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect((await load()).conditions).toEqual([acme, { ...outside, effect: "ALLOW" }]);
      expect(await compiledValues()).toContainEqual(acmeRule);
    });
  });

  describe("DELETE /v1/dashboard/rules/:agentKey/:actionId", () => {
    const cellRow = (agentKey: string, actionId: string) =>
      prisma.ruleGridCell.findUnique({
        where: {
          cellKey: { layer: "ADMIN", subjectType: "ORG", subjectId: "*", tenantId: a.tenantId, agentKey, actionId },
        },
      });
    const enabledVersions = (policyIdentifier: string) =>
      prisma.policy.findMany({
        where: { tenantId: a.tenantId, policyIdentifier, isEnabled: true },
        select: { version: true },
      });

    async function agentWithCell(effect: string): Promise<string> {
      const { randomUUID } = await import("crypto");
      const agentId = randomUUID();
      await prisma.agent.create({ data: { id: agentId, tenantId: a.tenantId, name: `clear-${effect}` } });
      await request(app)
        .put(`/v1/dashboard/rules/${agentId}/gmail.create_draft`)
        .set(as(a.tokens.admin))
        .send({ effect })
        .expect(200);
      return agentId;
    }

    it("rejects a VIEWER and a REVIEWER with 403 and keeps the cell", async () => {
      const agentId = await agentWithCell("ALLOW");

      for (const token of [a.tokens.viewer, a.tokens.reviewer]) {
        const response = await request(app).delete(`/v1/dashboard/rules/${agentId}/gmail.create_draft`).set(as(token));
        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe("insufficient_role");
      }

      expect(await cellRow(agentId, "gmail.create_draft")).toMatchObject({ effect: "ALLOW" });
      expect(await enabledVersions(`grid:${agentId}:gmail.create_draft`)).toEqual([{ version: 1 }]);
    });

    it("drops the agent's cell, disables its policy and logs rule.changed, so the agent follows *", async () => {
      const agentId = await agentWithCell("ALLOW");
      const policyId = `grid:${agentId}:gmail.create_draft`;

      const response = await request(app)
        .delete(`/v1/dashboard/rules/${agentId}/gmail.create_draft`)
        .set(as(a.tokens.admin));

      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body).toEqual({
        cleared: { agent_key: agentId, action_id: "gmail.create_draft", policy_id: policyId, disabled_version: 1 },
      });
      expect(await cellRow(agentId, "gmail.create_draft")).toBeNull();
      expect(await enabledVersions(policyId)).toEqual([]);

      const logged = await prisma.decisionLog.findMany({
        where: { tenantId: a.tenantId, kind: "rule.changed" },
        orderBy: { seq: "desc" },
        take: 1,
        select: { payload: true },
      });
      expect(logged[0].payload).toMatchObject({
        change: "disabled",
        policyIdentifier: policyId,
        oldVersion: 1,
        newVersion: null,
        enabled: false,
        changedByUserId: a.userIds.admin,
      });

      const grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
      const star = cellOf(grid.body, "*", "gmail.create_draft");
      expect(cellOf(grid.body, agentId, "gmail.create_draft")).toMatchObject({
        source: "inherited",
        effect: star?.effect,
        decided_by: "grid:*:gmail.create_draft",
      });

      // Saving the cell again continues the version numbers.
      const saved = await request(app)
        .put(`/v1/dashboard/rules/${agentId}/gmail.create_draft`)
        .set(as(a.tokens.admin))
        .send({ effect: "BLOCK" });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body.cell).toMatchObject({ policy_version: 2 });
    });

    it("refuses to clear the * row", async () => {
      const response = await request(app).delete("/v1/dashboard/rules/*/gmail.create_draft").set(as(a.tokens.admin));
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("cannot_clear_default");
      expect(await cellRow("*", "gmail.create_draft")).not.toBeNull();
    });

    it("answers 404 when the agent has no cell of its own", async () => {
      const response = await request(app)
        .delete(`/v1/dashboard/rules/${a.spareAgentId}/gmail.create_draft`)
        .set(as(a.tokens.admin));
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("cell_not_found");
    });

    it("answers 409 for a cell whose policy was edited as JSON", async () => {
      const agentId = await agentWithCell("ASK");
      const policyId = `grid:${agentId}:gmail.create_draft`;
      const current = await prisma.policy.findFirstOrThrow({
        where: { tenantId: a.tenantId, policyIdentifier: policyId, isEnabled: true },
      });
      await writeHandWrittenPolicy(prisma, a.tenantId, {
        ...(current.policyJson as Record<string, unknown>),
        default_effect: "deny",
      });

      const response = await request(app)
        .delete(`/v1/dashboard/rules/${agentId}/gmail.create_draft`)
        .set(as(a.tokens.admin));
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("custom_policy");
      expect(await cellRow(agentId, "gmail.create_draft")).toMatchObject({ custom: true });
    });

    it("answers 409 and changes nothing when a save commits while the clear is running", async () => {
      const { CHAIN_TX_OPTIONS } = await import("../../audit/chain");
      const agentId = await agentWithCell("ALLOW");
      const policyId = `grid:${agentId}:gmail.create_draft`;
      const key = { tenantId: a.tenantId, agentKey: agentId, actionId: "gmail.create_draft" };

      // Run the clear in a transaction whose first policy read lets another admin's save commit
      // right after it, on its own connection: the clear has read v1 but locked nothing yet.
      let interleaved = false;
      const clear = prisma.$transaction(async (tx) => {
        const policy = new Proxy(tx.policy, {
          get(target, prop, receiver) {
            if (prop !== "findFirst") return Reflect.get(target, prop, receiver);
            return async (args: Parameters<typeof tx.policy.findFirst>[0]) => {
              const row = await target.findFirst(args);
              if (!interleaved) {
                interleaved = true;
                await request(app)
                  .put(`/v1/dashboard/rules/${agentId}/gmail.create_draft`)
                  .set(as(a.tokens.admin))
                  .send({ effect: "BLOCK" })
                  .expect(200);
              }
              return row;
            };
          },
        });
        const db = new Proxy(tx, { get: (target, prop) => (prop === "policy" ? policy : Reflect.get(target, prop)) });
        return clearGridCell(db, key, a.userIds.admin);
      }, CHAIN_TX_OPTIONS);

      await expect(clear).rejects.toMatchObject({ status: 409, code: "conflict" });
      expect(interleaved).toBe(true);
      // The concurrent save stands: its cell and its version 2, nothing disabled by the clear.
      expect(await cellRow(agentId, "gmail.create_draft")).toMatchObject({ effect: "BLOCK", custom: false });
      expect(await enabledVersions(policyId)).toEqual([{ version: 2 }]);
    });

    it("clears a cell whose policy is no longer enabled, with nothing to disable", async () => {
      const agentId = await agentWithCell("ALLOW");
      await prisma.policy.updateMany({
        where: { tenantId: a.tenantId, policyIdentifier: `grid:${agentId}:gmail.create_draft` },
        data: { isEnabled: false },
      });

      const response = await request(app)
        .delete(`/v1/dashboard/rules/${agentId}/gmail.create_draft`)
        .set(as(a.tokens.admin));

      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.cleared).toMatchObject({ disabled_version: null });
      expect(await cellRow(agentId, "gmail.create_draft")).toBeNull();
    });

    it("does not let tenant B clear tenant A's cells", async () => {
      const agentId = await agentWithCell("ALLOW");

      const response = await request(app)
        .delete(`/v1/dashboard/rules/${agentId}/gmail.create_draft`)
        .set(as(b.tokens.admin));
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("agent_not_found");
      expect(await cellRow(agentId, "gmail.create_draft")).toMatchObject({ effect: "ALLOW" });
    });
  });
});
