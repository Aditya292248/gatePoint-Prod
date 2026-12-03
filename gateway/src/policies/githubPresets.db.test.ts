// The GitHub presets decide real github.commit_file calls: rows built by presetCondition are saved
// through PUT /v1/dashboard/rules, compiled, and evaluated by executeAction against facts the fake
// GitHub reports (its real default branch, the repository's canonical name). Real Postgres,
// CONNECTOR_MODE=fake.
//
// Negative cases:
// - "Only these repos" denies another repository, and a lookalike, without writing to it.
// - A repository the agent spells in another case still counts as the listed one (GitHub's own name
//   is what the rule sees), and one with a trailing slash is refused as invalid arguments: neither is
//   a way around the rule.
// - The rules API refuses a repository row spelled "Acme/Web" or "acme/web/" (it would never match,
//   so a Block on it would block nothing).
// - "Never the default branch" holds a commit that leaves the branch out, and one that names the
//   default branch in another case.
// - "Never workflow files" holds a commit under .github/workflows/, in any case.
import { randomBytes, randomUUID } from "crypto";
import type { Express } from "express";
import {
  commitFile,
  GITHUB_DEMO_DOCS_REPO,
  GITHUB_DEMO_FEATURE_BRANCH,
  GITHUB_DEMO_REPO,
  GITHUB_PERMISSIONS,
  presetCondition,
} from "@gatepoint/connectors";
import type { GridCondition } from "@gatepoint/policy";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction } = await import("../pipeline/executeAction");
const { existingFakeGitHubClient, resetFakeGitHubRepos } = await import("../pipeline/connectors/github");

describe.skipIf(!databaseUrl)("GitHub presets govern executeAction (real database, fake GitHub)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  let connectionId: string;

  const admin = () => ({ "X-Root-Admin-Token": t.tokens.admin });

  beforeAll(async () => {
    const { createApp } = await import("../app");
    app = createApp();
    ({ prisma } = await import("../prisma"));
    const { seedGridDefaults } = await import("./gridCells");

    t = await seedTenant(prisma, "gh-presets");
    // seedTenant writes an allow-everything policy for its agent; the grid must be all that applies.
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        connectorId: "github",
        externalAccountId: String(randomBytes(3).readUIntBE(0, 3)),
        externalEmail: "priya-acme",
        grantedScopes: Object.values(GITHUB_PERMISSIONS),
      },
    });
    connectionId = connection.id;
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeGitHubRepos();
  });

  /** An agent whose own github.commit_file cell is Allow with these rows. */
  async function agentWith(conditions: GridCondition[]): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `gh-presets-${id.slice(0, 8)}` } });
    const response = await request(app)
      .put(`/v1/dashboard/rules/${id}/github.commit_file`)
      .set(admin())
      .send({ effect: "ALLOW", conditions });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return id;
  }

  const commit = (agentId: string, args: Record<string, unknown>) =>
    executeAction({
      tenantId: t.tenantId,
      agentId,
      userId: t.userIds.admin,
      actionId: "github.commit_file",
      args: { path: "README.md", content: "# hi\n", message: "Update", ...args },
    });

  /** Commits the fake GitHub recorded for this tenant's connection. */
  const commits = () => existingFakeGitHubClient({ tenantId: t.tenantId, connectionId })?.commits ?? [];

  describe("Only these repos", () => {
    let agentId: string;
    beforeAll(async () => {
      agentId = await agentWith([presetCondition(commitFile, "only_repos", { values: ["Acme/Web/"] })]);
    });

    it("lets the listed repository through", async () => {
      expect(await commit(agentId, { repo: GITHUB_DEMO_REPO, branch: GITHUB_DEMO_FEATURE_BRANCH })).toMatchObject({
        status: "succeeded",
      });
      expect(commits()).toHaveLength(1);
    });

    it("denies another repository, without writing to it", async () => {
      const result = await commit(agentId, { repo: GITHUB_DEMO_DOCS_REPO, branch: "main" });
      expect(result).toMatchObject({ status: "denied", phase: "request" });
      expect(commits()).toHaveLength(0);
      const call = await prisma.toolCall.findUniqueOrThrow({ where: { id: result.toolCallId } });
      expect(call.status).not.toBe("SUCCEEDED");
    });

    it("counts a repository spelled in another case as the listed one (GitHub's name is what the rule sees)", async () => {
      expect(await commit(agentId, { repo: "ACME/Web", branch: GITHUB_DEMO_FEATURE_BRANCH })).toMatchObject({
        status: "succeeded",
      });
    });

    it("refuses a repository with a trailing slash as invalid arguments, so it cannot slip past", async () => {
      await expect(commit(agentId, { repo: "acme/docs/", branch: "main" })).rejects.toMatchObject({
        code: "invalid_args",
      });
      expect(commits()).toHaveLength(0);
    });
  });

  describe("Never the default branch", () => {
    let agentId: string;
    beforeAll(async () => {
      agentId = await agentWith([presetCondition(commitFile, "never_default_branch")]);
    });

    it("holds a commit that leaves the branch out (it goes to the default branch)", async () => {
      expect(await commit(agentId, { repo: GITHUB_DEMO_REPO })).toMatchObject({ status: "approval_pending" });
      expect(commits()).toHaveLength(0);
    });

    it("holds a commit that names the default branch in another case", async () => {
      expect(await commit(agentId, { repo: GITHUB_DEMO_REPO, branch: "Main" })).toMatchObject({
        status: "approval_pending",
      });
    });

    it("lets a commit to another branch through", async () => {
      expect(await commit(agentId, { repo: GITHUB_DEMO_REPO, branch: GITHUB_DEMO_FEATURE_BRANCH })).toMatchObject({
        status: "succeeded",
      });
    });
  });

  describe("Never workflow files", () => {
    let agentId: string;
    beforeAll(async () => {
      agentId = await agentWith([presetCondition(commitFile, "never_workflow_files")]);
    });

    it.each([".github/workflows/deploy.yml", ".GitHub/Workflows/deploy.yml"])(
      "holds a commit to %s, even on a feature branch",
      async (path) => {
        expect(
          await commit(agentId, { repo: GITHUB_DEMO_REPO, branch: GITHUB_DEMO_FEATURE_BRANCH, path }),
        ).toMatchObject({ status: "approval_pending" });
        expect(commits()).toHaveLength(0);
      },
    );

    it("lets a commit to another file through", async () => {
      expect(
        await commit(agentId, { repo: GITHUB_DEMO_REPO, branch: GITHUB_DEMO_FEATURE_BRANCH, path: "docs/notes.md" }),
      ).toMatchObject({ status: "succeeded" });
    });
  });

  describe("the rules API", () => {
    it.each([
      ["different case", ["Acme/Web"]],
      ["a trailing slash", ["acme/web/"]],
    ])("refuses a repository row spelled with %s", async (_label, value) => {
      const agentId = randomUUID();
      await prisma.agent.create({
        data: { id: agentId, tenantId: t.tenantId, name: `gh-presets-${agentId.slice(0, 8)}` },
      });
      const response = await request(app)
        .put(`/v1/dashboard/rules/${agentId}/github.commit_file`)
        .set(admin())
        .send({ effect: "ALLOW", conditions: [{ field: "derived.repo", operator: "not_in", value, effect: "BLOCK" }] });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_condition");
      expect(response.body.error.message).toMatch(/lowercase owner\/name/);
    });

    it("serves each action's presets and the repository format", async () => {
      const response = await request(app).get("/v1/dashboard/rules").set(admin());
      expect(response.status).toBe(200);
      const action = response.body.actions.find((a: { id: string }) => a.id === "github.commit_file");
      expect(action.condition_presets.map((p: { id: string }) => p.id)).toEqual([
        "only_repos",
        "never_default_branch",
        "never_workflow_files",
      ]);
      expect(action.condition_presets[1]).toMatchObject({
        label: "Ask before targeting the default branch",
        field: "derived.is_default_branch",
        operator: "equals",
        value: true,
        effect: "ASK",
        sentences: { ASK: "Will ask you before committing to a default branch" },
      });
      expect(action.condition_fields.find((f: { field: string }) => f.field === "derived.repo")).toMatchObject({
        kind: "text",
        format: "repository",
      });
      expect(response.body.actions.find((a: { id: string }) => a.id === "gmail.forward").condition_presets).toEqual([]);
    });
  });
});
