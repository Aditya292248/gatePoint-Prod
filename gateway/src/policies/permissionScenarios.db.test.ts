// The Permissions panel's three scenarios, saved the way the page saves them (one PATCH per scope,
// a change per action id) and decided by executeAction against the fake Gmail and GitHub. Real
// Postgres, CONNECTOR_MODE=fake.
//   1. Gmail search Allow with a search-text condition, full-message reads Ask.
//   2. Only these repos on github.get_file alone.
//   3. Ask before targeting the default branch on github.create_pull_request alone.
//
// Negative cases: the search condition never reaches reads, Only these repos on get_file never
// limits search_issues or list_repos (they have no repo fact), the default-branch preset never holds
// an issue, an agent's rules never change another agent, and the rules API refuses Only these repos
// on an action without the repo fact.
import { randomBytes, randomUUID } from "crypto";
import type { Express } from "express";
import {
  createPullRequest,
  DEMO_INJECTION_MESSAGE_ID,
  getFile,
  GITHUB_DEMO_DOCS_REPO,
  GITHUB_DEMO_FEATURE_BRANCH,
  GITHUB_DEMO_REPO,
  GITHUB_PERMISSIONS,
  GMAIL_SCOPES,
  presetCondition,
} from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction } = await import("../pipeline/executeAction");
const { resetFakeMailboxes } = await import("../pipeline/connectors/gmail");
const { resetFakeGitHubRepos } = await import("../pipeline/connectors/github");

describe.skipIf(!databaseUrl)("the permission panel's scenarios decide real calls (real database, fakes)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;

  const admin = () => ({ "X-Root-Admin-Token": t.tokens.admin });

  beforeAll(async () => {
    const { createApp } = await import("../app");
    app = createApp();
    ({ prisma } = await import("../prisma"));
    const { seedGridDefaults } = await import("./gridCells");

    t = await seedTenant(prisma, "perm-scenarios");
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { verifiedDomains: ["acme.com"] } });
    // seedTenant writes an allow-everything policy for its agent; the grid must be all that applies.
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
    await prisma.connection.createMany({
      data: [
        {
          tenantId: t.tenantId,
          userId: t.userIds.admin,
          connectorId: "google",
          externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
          externalEmail: "priya@acme.com",
          grantedScopes: [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send],
        },
        {
          tenantId: t.tenantId,
          userId: t.userIds.admin,
          connectorId: "github",
          externalAccountId: String(randomBytes(3).readUIntBE(0, 3)),
          externalEmail: "priya-acme",
          grantedScopes: Object.values(GITHUB_PERMISSIONS),
        },
      ],
    });
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeMailboxes();
    resetFakeGitHubRepos();
  });

  async function newAgent(): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `perm-${id.slice(0, 8)}` } });
    return id;
  }

  /** One save from the panel: every changed action of one scope, in one request. */
  async function save(agentKey: string, changes: object[]) {
    const response = await request(app).patch(`/v1/dashboard/rules/${agentKey}`).set(admin()).send({ changes });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }

  const call = (agentId: string, actionId: string, args: object) =>
    executeAction({ tenantId: t.tenantId, agentId, userId: t.userIds.admin, actionId, args });

  /** The rules as the page reloads them: the agent's own cell for an action. */
  async function reloadedCell(agentKey: string, actionId: string) {
    const response = await request(app).get("/v1/dashboard/rules").set(admin());
    expect(response.status).toBe(200);
    return response.body.cells.find(
      (cell: { agent_key: string; action_id: string }) => cell.agent_key === agentKey && cell.action_id === actionId,
    );
  }

  describe("1. Gmail search Allow with a search condition, full-message reads Ask", () => {
    let agentId: string;
    let bystander: string;
    const searchCondition = { field: "args.query", operator: "contains", value: "password", effect: "BLOCK" };

    beforeAll(async () => {
      agentId = await newAgent();
      bystander = await newAgent();
      await save(agentId, [
        { action_id: "gmail.search_messages", effect: "ALLOW", conditions: [searchCondition] },
        { action_id: "gmail.get_message", effect: "ASK", conditions: [] },
      ]);
    });

    it("keeps both settings, keyed by action id, after a reload", async () => {
      expect(await reloadedCell(agentId, "gmail.search_messages")).toMatchObject({
        effect: "ALLOW",
        source: "cell",
        conditions: [searchCondition],
      });
      expect(await reloadedCell(agentId, "gmail.get_message")).toMatchObject({
        effect: "ASK",
        source: "cell",
        conditions: [],
      });
    });

    it("allows a search, and blocks the search the condition names", async () => {
      expect(await call(agentId, "gmail.search_messages", { query: "invoice" })).toMatchObject({ status: "succeeded" });
      expect(await call(agentId, "gmail.search_messages", { query: "reset password" })).toMatchObject({
        status: "denied",
        phase: "request",
      });
    });

    it("asks before reading a full message (the search condition does not reach it)", async () => {
      expect(await call(agentId, "gmail.get_message", { messageId: DEMO_INJECTION_MESSAGE_ID })).toMatchObject({
        status: "approval_pending",
      });
    });

    it("negative case: another agent keeps the workspace default", async () => {
      expect(await call(bystander, "gmail.search_messages", { query: "reset password" })).toMatchObject({
        status: "succeeded",
      });
      expect(await call(bystander, "gmail.get_message", { messageId: DEMO_INJECTION_MESSAGE_ID })).toMatchObject({
        status: "succeeded",
      });
    });
  });

  describe("2. Only these repos on github.get_file", () => {
    let agentId: string;
    const onlyWeb = () => presetCondition(getFile, "only_repos", { values: [GITHUB_DEMO_REPO] });

    beforeAll(async () => {
      agentId = await newAgent();
      await save(agentId, [{ action_id: "github.get_file", effect: "ALLOW", conditions: [onlyWeb()] }]);
    });

    it("keeps the condition on get_file after a reload, and on nothing else", async () => {
      expect(await reloadedCell(agentId, "github.get_file")).toMatchObject({
        effect: "ALLOW",
        source: "cell",
        conditions: [onlyWeb()],
      });
      expect(await reloadedCell(agentId, "github.search_issues")).toMatchObject({
        source: "inherited",
        conditions: [],
      });
      expect(await reloadedCell(agentId, "github.list_repos")).toMatchObject({ source: "inherited", conditions: [] });
    });

    it("reads a file in the listed repository, and refuses one in another", async () => {
      expect(await call(agentId, "github.get_file", { repo: GITHUB_DEMO_REPO, path: "README.md" })).toMatchObject({
        status: "succeeded",
      });
      expect(await call(agentId, "github.get_file", { repo: GITHUB_DEMO_DOCS_REPO, path: "README.md" })).toMatchObject({
        status: "denied",
        phase: "request",
      });
    });

    it("negative case: Read actions without the repo fact are not limited by it", async () => {
      expect(await call(agentId, "github.search_issues", { query: "deploy" })).toMatchObject({ status: "succeeded" });
      expect(await call(agentId, "github.list_repos", {})).toMatchObject({ status: "succeeded" });
    });

    it("negative case: the rules API refuses the preset on an action without the repo fact", async () => {
      const response = await request(app)
        .patch(`/v1/dashboard/rules/${agentId}`)
        .set(admin())
        .send({ changes: [{ action_id: "github.search_issues", effect: "ALLOW", conditions: [onlyWeb()] }] });
      expect(response.status).toBe(400);
      expect(await reloadedCell(agentId, "github.search_issues")).toMatchObject({
        source: "inherited",
        conditions: [],
      });
    });
  });

  describe("3. Ask before targeting the default branch on github.create_pull_request", () => {
    let agentId: string;
    const askDefault = () => presetCondition(createPullRequest, "never_default_branch");

    beforeAll(async () => {
      agentId = await newAgent();
      await save(agentId, [
        { action_id: "github.create_pull_request", effect: "ALLOW", conditions: [askDefault()] },
        { action_id: "github.create_issue", effect: "ALLOW", conditions: [] },
      ]);
    });

    it("is an Ask rule, as its label says, and keeps it after a reload", async () => {
      expect(askDefault().effect).toBe("ASK");
      expect(await reloadedCell(agentId, "github.create_pull_request")).toMatchObject({
        effect: "ALLOW",
        conditions: [{ field: "derived.is_default_branch", operator: "equals", value: true, effect: "ASK" }],
      });
    });

    it("asks before a pull request into the default branch, also when the base is left out", async () => {
      const pr = { repo: GITHUB_DEMO_REPO, title: "Bump engines", head: GITHUB_DEMO_FEATURE_BRANCH };
      expect(await call(agentId, "github.create_pull_request", { ...pr, base: "main" })).toMatchObject({
        status: "approval_pending",
      });
      expect(await call(agentId, "github.create_pull_request", pr)).toMatchObject({ status: "approval_pending" });
    });

    it("lets a pull request into another branch through", async () => {
      expect(
        await call(agentId, "github.create_pull_request", {
          repo: GITHUB_DEMO_REPO,
          title: "Into release",
          head: GITHUB_DEMO_FEATURE_BRANCH,
          base: "release",
        }),
      ).toMatchObject({ status: "succeeded" });
    });

    it("negative case: opening an issue is not held by it", async () => {
      expect(
        await call(agentId, "github.create_issue", { repo: GITHUB_DEMO_REPO, title: "Flaky test", body: "" }),
      ).toMatchObject({ status: "succeeded" });
    });
  });
});
