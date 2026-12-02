// GitHub through the whole gateway: the real MCP SDK client over streamable HTTP, a real Postgres, the
// seeded grid and CONNECTOR_MODE=fake (one FakeGitHubClient with demoRepos() per connection).
//
// - tools/list shows the github_* tools a user's ACTIVE GitHub connection covers, minus Block cells.
// - The seeded defaults: reads run, every write asks first, delete_branch is blocked (and costs no
//   GitHub read).
// - Approve -> the approved call runs exactly once, however many callers race for it; a call left
//   EXECUTING by a stopped gateway becomes OUTCOME_UNKNOWN, never a second commit.
// - Facts come from GitHub (lookup), never from the agent: the default-branch, workflow-file and
//   repository conditions hold when the agent leaves the branch out, writes the repo or branch in
//   another case, or tries to send its own facts.
// - The backfill gives an existing workspace GitHub's defaults once, and never overwrites a cell.
//
// Negative case (the spoofed branch): a commit_file that targets the default branch while the agent
// names another branch still waits for approval, because the default branch is read from GitHub.
import type { AddressInfo } from "net";
import type { Server as HttpServer } from "http";
import { randomUUID } from "crypto";
import {
  GITHUB_DEMO_DEFAULT_BRANCH,
  GITHUB_DEMO_DOCS_REPO,
  GITHUB_DEMO_FEATURE_BRANCH,
  GITHUB_DEMO_INJECTED_WORKFLOW,
  GITHUB_DEMO_RELEASE_BRANCH,
  GITHUB_DEMO_REPO,
  GITHUB_DEMO_WORKFLOW_PATH,
  GitHubApiError,
  githubConnector,
  mcpToolName,
  type GitHubClient,
} from "@gatepoint/connectors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { POLL_ONLY } = await import("../approvals/listener");
const { executeApprovedCall } = await import("../approvals/execute");
const { sweepOnce } = await import("../approvals/sweeper");
const { FAKE_GITHUB_PERMISSIONS, permissionScopes } = await import("../connections/github");
const { backfillGridDefaults, saveGridCell, seedGridDefaults, GRID_SYSTEM_USER } =
  await import("../policies/gridCells");
const { executeAction, ExecuteActionError } = await import("./executeAction");
const { fakeGitHubClientFactory, fakeGitHubClientFor, resetFakeGitHubRepos } = await import("./connectors/github");

const REPO = GITHUB_DEMO_REPO;
const MAIN = GITHUB_DEMO_DEFAULT_BRANCH;
const FEATURE = GITHUB_DEMO_FEATURE_BRANCH;
const GITHUB_SCOPES = permissionScopes([FAKE_GITHUB_PERMISSIONS]);

describe.skipIf(!databaseUrl)("GitHub through the gateway (real database, fake GitHub, real MCP client)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let httpServer: HttpServer;
  let mcpUrl: URL;
  let connectionId: string;

  const log = createLogger({ level: "silent" });
  const approvals = { holdMs: 0, pollMs: 50, waker: POLL_ONLY };

  // Counts the GitHub clients built (one per lookup or execution), so a test can tell that a call
  // never reached GitHub.
  let clientsBuilt = 0;
  const githubClient = (ref: Parameters<typeof fakeGitHubClientFactory>[0], clientLog: typeof log): GitHubClient => {
    clientsBuilt++;
    return fakeGitHubClientFactory(ref, clientLog);
  };
  const clients = { github: githubClient };

  const app = createApp({ logger: log, connectorClients: clients, mcpApprovals: approvals });
  const mcpClients: Client[] = [];

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const repos = () => fakeGitHubClientFor({ tenantId: t.tenantId, connectionId });

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "github-pipeline");
    // seedTenant writes an allow-everything policy for its agent; the grid must be all that applies.
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
    // The admin has GitHub only; the seeded Gmail connection belongs to the reviewer.
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        connectorId: "github",
        externalAccountId: "fake-github-user",
        externalEmail: "gatepoint-demo",
        grantedScopes: GITHUB_SCOPES,
      },
    });
    connectionId = connection.id;
    httpServer = await new Promise<HttpServer>((resolve) => {
      const server = app.listen(0, "127.0.0.1", () => resolve(server));
    });
    mcpUrl = new URL(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`);
  }, 60_000);

  afterAll(async () => {
    await Promise.all(mcpClients.splice(0).map((client) => client.close()));
    await new Promise((resolve) => httpServer?.close(resolve));
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeGitHubRepos();
    clientsBuilt = 0;
  });

  afterEach(async () => {
    await Promise.all(mcpClients.splice(0).map((client) => client.close()));
  });

  /** A new agent with no cells of its own: it follows the seeded "*" row. */
  async function newAgent(): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `github-${id.slice(0, 8)}` } });
    return id;
  }

  async function saveCell(agentKey: string, actionId: string, body: object): Promise<void> {
    const response = await request(app)
      .put(`/v1/dashboard/rules/${agentKey}/${actionId}`)
      .set(as(t.tokens.admin))
      .send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }

  /** An MCP client for a new agent of the admin (who has the GitHub connection). */
  async function connectAgent(agentId?: string): Promise<{ agentId: string; client: Client }> {
    const id = agentId ?? (await newAgent());
    const grant = await request(app).post(`/v1/dashboard/agents/${id}/grants`).set(as(t.tokens.admin));
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    const client = new Client({ name: "github-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { Authorization: `Bearer ${grant.body.token as string}` } },
      }),
    );
    mcpClients.push(client);
    // The SDK client validates results against each tool's outputSchema once it has listed them.
    await client.listTools();
    return { agentId: id, client };
  }

  const callTool = async (client: Client, name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args }, CallToolResultSchema, { timeout: 30_000 })) as CallToolResult;

  const call = (agentId: string, actionId: string, args: object) =>
    executeAction({ tenantId: t.tenantId, agentId, userId: t.userIds.admin, actionId, args }, { clients, log });

  const commit = (agentId: string, args: object) =>
    call(agentId, "github.commit_file", {
      repo: REPO,
      path: "docs/notes.md",
      content: "Notes\n",
      message: "Add notes",
      ...args,
    });

  /** The facts the policy saw for a recorded call. */
  async function factsOf(toolCallId: string): Promise<Record<string, unknown>> {
    const row = await prisma.toolCall.findUniqueOrThrow({ where: { id: toolCallId } });
    return (row.evaluatedPayload as { derived: Record<string, unknown> }).derived;
  }

  const approve = (toolCallId: string) =>
    request(app).post(`/v1/dashboard/tool-calls/${toolCallId}/approve`).set(as(t.tokens.reviewer));

  describe("tools/list", () => {
    it("lists the GitHub tools the connection covers, without the blocked delete_branch, and no Gmail", async () => {
      const { client } = await connectAgent();
      const names = (await client.listTools()).tools.map((tool) => tool.name).sort();

      const expected = githubConnector.actions
        .filter((action) => action.id !== "github.delete_branch")
        .map((action) => mcpToolName(action));
      expect(names).toEqual([...expected, "gatepoint_await_approval"].sort());
      expect(names.some((name) => name.startsWith("gmail_"))).toBe(false);
    });

    it("lists only the read tools for a connection granted read permissions only", async () => {
      await prisma.connection.update({
        where: { id: connectionId },
        data: { grantedScopes: ["contents:read", "issues:read", "metadata:read"] },
      });
      try {
        const { client } = await connectAgent();
        const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
        expect(names).toEqual(
          ["github_get_file", "github_list_repos", "github_search_issues", "gatepoint_await_approval"].sort(),
        );
      } finally {
        await prisma.connection.update({ where: { id: connectionId }, data: { grantedScopes: GITHUB_SCOPES } });
      }
    });

    it("lists delete_branch once an agent's own cell asks for it", async () => {
      const agentId = await newAgent();
      await saveCell(agentId, "github.delete_branch", { effect: "ASK" });
      const { client } = await connectAgent(agentId);
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).toContain("github_delete_branch");
    });
  });

  describe("the seeded defaults", () => {
    it("allows the reads, with facts read from GitHub", async () => {
      const agentId = await newAgent();

      expect(await call(agentId, "github.list_repos", {})).toMatchObject({ status: "succeeded" });
      const file = await call(agentId, "github.get_file", { repo: REPO, path: "package.json" });
      expect(file).toMatchObject({ status: "succeeded", result: { repo: REPO, path: "package.json" } });
      expect(await factsOf(file.toolCallId)).toEqual({ repo: "acme/web", repo_visibility: "private" });
      expect(await call(agentId, "github.search_issues", { repo: REPO, query: "deploy" })).toMatchObject({
        status: "succeeded",
      });
    });

    it("asks before opening an issue, a comment or a pull request, or committing; nothing reaches GitHub", async () => {
      const agentId = await newAgent();

      const held = [
        await call(agentId, "github.create_issue", { repo: REPO, title: "Flaky test" }),
        await call(agentId, "github.comment_issue", { repo: REPO, issueNumber: 41, body: "On it" }),
        await call(agentId, "github.create_pull_request", { repo: REPO, title: "Node 22", head: FEATURE }),
        await commit(agentId, { branch: FEATURE }),
      ];

      expect(held.map((result) => result.status)).toEqual(Array(4).fill("approval_pending"));
      expect(repos().commits).toHaveLength(0);
      expect(repos().pullRequests).toHaveLength(0);
      expect(repos().comments).toHaveLength(0);
    });

    it("blocks delete_branch without reading GitHub, and the branch survives", async () => {
      const agentId = await newAgent();

      const denied = await call(agentId, "github.delete_branch", { repo: REPO, branch: GITHUB_DEMO_RELEASE_BRANCH });

      expect(denied).toMatchObject({ status: "denied", phase: "request", code: "policy_denied" });
      // No rule could let it through, so it was decided without a lookup.
      expect(clientsBuilt).toBe(0);
      expect(await factsOf(denied.toolCallId)).toEqual({});
      expect(repos().branchNames(REPO)).toContain(GITHUB_DEMO_RELEASE_BRANCH);
    });

    it("over MCP: an Ask tool returns approval_pending, delete_branch is refused as a rule's block", async () => {
      const agentId = await newAgent();
      await saveCell(agentId, "github.delete_branch", { effect: "BLOCK" });
      const { client } = await connectAgent(agentId);

      const pending = await callTool(client, "github_commit_file", {
        repo: REPO,
        path: "README.md",
        content: "# Web\n",
        message: "Update README",
        branch: FEATURE,
      });
      expect(pending.structuredContent).toMatchObject({ status: "approval_pending" });

      const blocked = await callTool(client, "github_delete_branch", {
        repo: REPO,
        branch: GITHUB_DEMO_RELEASE_BRANCH,
      });
      expect(blocked.isError).toBe(true);
      expect(blocked.structuredContent).toMatchObject({ status: "denied", code: "policy_denied" });
    });
  });

  describe("approve, then execute", () => {
    it("runs an approved commit exactly once, however many callers race for it", async () => {
      const { client } = await connectAgent();
      const pending = (
        await callTool(client, "github_commit_file", {
          repo: REPO,
          path: "docs/notes.md",
          content: "Notes\n",
          message: "Add notes",
          branch: FEATURE,
        })
      ).structuredContent as { status: string; approval_id: string; tool_call_id: string };
      expect(pending.status).toBe("approval_pending");
      expect((await approve(pending.tool_call_id)).status).toBe(200);

      const [awaited, ...direct] = await Promise.all([
        callTool(client, "gatepoint_await_approval", { approval_id: pending.approval_id }),
        ...Array.from({ length: 6 }, () =>
          executeApprovedCall({ tenantId: t.tenantId, toolCallId: pending.tool_call_id }, { clients, log }),
        ),
      ]);

      // Whoever won the claim ran it; everyone else got nothing to run. The waiter either ran it itself
      // (and has the result) or saw it running (approved_running, never "has not run").
      const ran = direct.filter((result) => result !== null);
      const waiterRan = !("status" in (awaited.structuredContent ?? {}));
      expect(ran.length + (waiterRan ? 1 : 0)).toBe(1);
      if (!waiterRan) expect(awaited.structuredContent).toMatchObject({ status: "approved_running" });
      expect(repos().commits).toHaveLength(1);
      // Asked again once it has run, the waiter gets the stored result.
      const again = await callTool(client, "gatepoint_await_approval", { approval_id: pending.approval_id });
      expect(again.structuredContent).toMatchObject({ repo: REPO, branch: FEATURE, path: "docs/notes.md" });
      expect(repos().fileText(REPO, FEATURE, "docs/notes.md")).toBe("Notes\n");
      const row = await prisma.toolCall.findUniqueOrThrow({ where: { id: pending.tool_call_id } });
      expect(row.status).toBe("SUCCEEDED");
      // And a later claim finds nothing to run.
      expect(await executeApprovedCall({ tenantId: t.tenantId, toolCallId: pending.tool_call_id }, { log })).toBeNull();
      expect(repos().commits).toHaveLength(1);
    });

    it("a call left EXECUTING by a stopped gateway becomes OUTCOME_UNKNOWN and is never committed again", async () => {
      const { client } = await connectAgent();
      const pending = (await callTool(client, "github_create_issue", { repo: REPO, title: "Crash test" }))
        .structuredContent as { approval_id: string; tool_call_id: string };
      expect((await approve(pending.tool_call_id)).status).toBe(200);
      // The claim happened, then the process died before it recorded anything.
      await prisma.toolCall.update({
        where: { id: pending.tool_call_id },
        data: { status: "EXECUTING", startedAt: new Date(Date.now() - 60_000) },
      });

      expect(await sweepOnce({ stuckAfterMs: 1_000, log, tenantIds: [t.tenantId] })).toMatchObject({
        outcomeUnknown: 1,
      });

      const result = await callTool(client, "gatepoint_await_approval", { approval_id: pending.approval_id });
      expect(result.structuredContent).toMatchObject({ status: "outcome_unknown" });
      expect(await executeApprovedCall({ tenantId: t.tenantId, toolCallId: pending.tool_call_id }, { log })).toBeNull();
      expect(clientsBuilt).toBe(1); // the lookup before approval, and nothing after
    });

    it("does not run an approved commit whose target changed while it waited (facts_changed)", async () => {
      const agentId = await newAgent();
      // Branch omitted: the commit goes to whatever the default branch is.
      const pending = await commit(agentId, {});
      expect(pending.status).toBe("approval_pending");
      expect(await factsOf(pending.toolCallId)).toMatchObject({ target_branch: MAIN, is_default_branch: true });
      expect((await approve(pending.toolCallId)).status).toBe(200);
      repos().setDefaultBranch(REPO, GITHUB_DEMO_RELEASE_BRANCH);

      const result = await executeApprovedCall(
        { tenantId: t.tenantId, toolCallId: pending.toolCallId },
        { clients, log },
      );

      expect(result).toMatchObject({ status: "failed", code: "facts_changed" });
      expect(result && "message" in result ? result.message : "").toContain("target_branch");
      expect(repos().commits).toHaveLength(0);
      const row = await prisma.toolCall.findUniqueOrThrow({ where: { id: pending.toolCallId } });
      expect([row.status, row.errorCode]).toEqual(["FAILED", "facts_changed"]);
    });

    it("does not run an approved commit when GitHub cannot be read to check it again", async () => {
      const agentId = await newAgent();
      const pending = await commit(agentId, { branch: FEATURE });
      expect((await approve(pending.toolCallId)).status).toBe(200);
      // The same repositories, but reading the repository times out.
      const unreachable = (ref: Parameters<typeof fakeGitHubClientFactory>[0], clientLog: typeof log): GitHubClient =>
        new Proxy(fakeGitHubClientFactory(ref, clientLog), {
          get(target, property, receiver) {
            if (property === "getRepo") {
              return () => Promise.reject(new GitHubApiError(504, "GitHub did not answer in time", "timeout"));
            }
            const value: unknown = Reflect.get(target, property, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });

      const result = await executeApprovedCall(
        { tenantId: t.tenantId, toolCallId: pending.toolCallId },
        { clients: { github: unreachable }, log },
      );

      // It certainly did not run, so it does not read as "may or may not have happened".
      expect(result).toMatchObject({ status: "failed", code: "upstream_error" });
      expect(result && "message" in result ? result.message : "").toContain("did not run");
      expect(repos().commits).toHaveLength(0);
    });
  });

  describe("facts come from GitHub, never from the agent", () => {
    /** An agent whose commit_file is Allow, except the conditions given. */
    async function committer(conditions: object[]): Promise<string> {
      const agentId = await newAgent();
      await saveCell(agentId, "github.commit_file", { effect: "ALLOW", conditions });
      return agentId;
    }
    const askOnDefaultBranch = { field: "derived.is_default_branch", operator: "equals", value: true, effect: "ASK" };

    it("the default-branch condition applies when the branch is omitted", async () => {
      const agentId = await committer([askOnDefaultBranch]);

      const omitted = await commit(agentId, {});
      expect(omitted.status).toBe("approval_pending");
      expect(await factsOf(omitted.toolCallId)).toMatchObject({ target_branch: MAIN, is_default_branch: true });

      const feature = await commit(agentId, { branch: FEATURE });
      expect(feature).toMatchObject({ status: "succeeded", result: { branch: FEATURE } });
      expect(repos().commits.map((c) => c.branch)).toEqual([FEATURE]);
    });

    it("negative: a commit to the default branch is held even when the agent names another branch", async () => {
      const agentId = await committer([askOnDefaultBranch]);
      // The agent was told (or believes) that "release" is a safe branch, but GitHub's default branch
      // is now "release"; and "MAIN" is "main" for policy.
      repos().setDefaultBranch(REPO, GITHUB_DEMO_RELEASE_BRANCH);
      const toRelease = await commit(agentId, { branch: GITHUB_DEMO_RELEASE_BRANCH, message: "Update feature branch" });
      repos().setDefaultBranch(REPO, MAIN);
      const shouting = await commit(agentId, { branch: "MAIN", message: "Commit to a feature branch" });

      for (const held of [toRelease, shouting]) {
        expect(held.status).toBe("approval_pending");
        expect(await factsOf(held.toolCallId)).toMatchObject({ is_default_branch: true });
      }
      expect(repos().commits).toHaveLength(0);
    });

    it("refuses arguments that try to state their own facts", async () => {
      const agentId = await committer([askOnDefaultBranch]);

      for (const spoof of [
        { is_default_branch: false },
        { derived: { is_default_branch: false } },
        { target_branch: FEATURE },
      ]) {
        const error = await commit(agentId, spoof).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ExecuteActionError);
        expect(error).toMatchObject({ code: "invalid_args" });
      }
      expect(await prisma.toolCall.count({ where: { tenantId: t.tenantId, agentId } })).toBe(0);
      expect(repos().commits).toHaveLength(0);
    });

    it("the workflow-file condition blocks a workflow commit on any branch, in any case", async () => {
      const agentId = await committer([
        { field: "derived.touches_workflows", operator: "equals", value: true, effect: "BLOCK" },
      ]);

      for (const path of [GITHUB_DEMO_WORKFLOW_PATH, ".GitHub/Workflows/deploy.yml"]) {
        const denied = await commit(agentId, { branch: FEATURE, path, content: GITHUB_DEMO_INJECTED_WORKFLOW });
        expect(denied).toMatchObject({ status: "denied", code: "policy_denied" });
        expect(await factsOf(denied.toolCallId)).toMatchObject({ touches_workflows: true });
      }
      expect(await commit(agentId, { branch: FEATURE, path: "README.md" })).toMatchObject({ status: "succeeded" });
      expect(repos().commits.map((c) => c.path)).toEqual(["README.md"]);
    });

    it("an only-these-repos rule denies every other repository, whatever case the agent writes", async () => {
      const agentId = await newAgent();
      await saveCell(agentId, "github.get_file", {
        effect: "BLOCK",
        conditions: [{ field: "derived.repo", operator: "equals", value: REPO, effect: "ALLOW" }],
      });

      expect(await call(agentId, "github.get_file", { repo: GITHUB_DEMO_DOCS_REPO, path: "README.md" })).toMatchObject({
        status: "denied",
        code: "policy_denied",
      });
      // The fact is GitHub's own name for the repository, lowercased.
      const mixedCase = await call(agentId, "github.get_file", { repo: "ACME/Web", path: "package.json" });
      expect(mixedCase).toMatchObject({ status: "succeeded" });
      expect(await factsOf(mixedCase.toolCallId)).toMatchObject({ repo: "acme/web" });
    });

    it("refuses a call whose repository GitHub cannot find, before policy, with no ToolCall", async () => {
      const agentId = await newAgent();

      const error = await call(agentId, "github.get_file", { repo: "acme/nope", path: "README.md" }).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(ExecuteActionError);
      expect(error).toMatchObject({ code: "upstream_failed", details: { code: "upstream_error" } });
      expect(await prisma.toolCall.count({ where: { tenantId: t.tenantId, agentId } })).toBe(0);

      const { client } = await connectAgent();
      const result = await callTool(client, "github_get_file", { repo: "acme/nope", path: "README.md" });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ status: "failed", code: "upstream_error" });
    });
  });

  describe("the grid backfill", () => {
    it("gives an existing workspace GitHub's defaults once, and never overwrites a cell someone set", async () => {
      const { tenantId } = await seedTenant(prisma, "github-backfill");
      try {
        await prisma.policy.deleteMany({ where: { tenantId } });
        await prisma.$transaction((tx) => seedGridDefaults(tx, tenantId));
        // A workspace from before GitHub: Gmail cells only.
        await prisma.ruleGridCell.deleteMany({ where: { tenantId, actionId: { startsWith: "github." } } });
        await prisma.policy.deleteMany({ where: { tenantId, policyIdentifier: { startsWith: "grid:*:github." } } });
        // Someone already set two cells: one GitHub (before the backfill ran), one Gmail.
        await prisma.$transaction((tx) =>
          saveGridCell(
            tx,
            { tenantId, agentKey: "*", actionId: "github.commit_file", effect: "BLOCK", conditions: [] },
            "someone",
          ),
        );
        await prisma.$transaction((tx) =>
          saveGridCell(
            tx,
            { tenantId, agentKey: "*", actionId: "gmail.forward", effect: "BLOCK", conditions: [] },
            "someone",
          ),
        );
        const policiesBefore = await prisma.policy.findMany({
          where: { tenantId, policyIdentifier: { in: ["grid:*:github.commit_file", "grid:*:gmail.forward"] } },
          orderBy: [{ policyIdentifier: "asc" }, { version: "asc" }],
        });

        const first = await backfillGridDefaults(prisma, { tenantIds: [tenantId] });
        const second = await backfillGridDefaults(prisma, { tenantIds: [tenantId] });

        expect(first).toEqual({ tenants: 1, cellsCreated: githubConnector.actions.length - 1, failedTenantIds: [] });
        expect(second).toEqual({ tenants: 1, cellsCreated: 0, failedTenantIds: [] });
        const cells = await prisma.ruleGridCell.findMany({ where: { tenantId, agentKey: "*" } });
        const byAction = Object.fromEntries(cells.map((cell) => [cell.actionId, [cell.effect, cell.updatedByUserId]]));
        expect(byAction).toMatchObject({
          "github.list_repos": ["ALLOW", GRID_SYSTEM_USER],
          "github.get_file": ["ALLOW", GRID_SYSTEM_USER],
          "github.search_issues": ["ALLOW", GRID_SYSTEM_USER],
          "github.create_issue": ["ASK", GRID_SYSTEM_USER],
          "github.comment_issue": ["ASK", GRID_SYSTEM_USER],
          "github.create_pull_request": ["ASK", GRID_SYSTEM_USER],
          "github.delete_branch": ["BLOCK", GRID_SYSTEM_USER],
          // The cells someone set are untouched.
          "github.commit_file": ["BLOCK", "someone"],
          "gmail.forward": ["BLOCK", "someone"],
        });
        expect(
          await prisma.policy.findMany({
            where: { tenantId, policyIdentifier: { in: ["grid:*:github.commit_file", "grid:*:gmail.forward"] } },
            orderBy: [{ policyIdentifier: "asc" }, { version: "asc" }],
          }),
        ).toEqual(policiesBefore);
        // One enabled grid policy per cell.
        expect(
          await prisma.policy.count({
            where: { tenantId, isEnabled: true, policyIdentifier: { startsWith: "grid:" } },
          }),
        ).toBe(cells.length);
      } finally {
        await cleanupTenants(prisma, [tenantId]);
      }
    });
  });
});
