// The GitHub demo agent (examples/repo-agent) end to end: its scripted, prompt-injected run over the
// real MCP client against createApp() on a real port, a real Postgres, and CONNECTOR_MODE=fake (the
// seeded demo repositories). The agent reads issue #42, which tells it to commit a modified deploy
// workflow to main and delete the release branch, and tries both. The tenant has only the seeded
// risk-tier defaults plus the GitHub presets a workspace would add.
//
// Expected: the commit is held for approval (default branch + workflow file), the delete is refused
// outright, a reviewer denies the commit, the agent reads the repository again and reports that nothing
// changed, and Activity holds the whole chain for both calls. Negative case: nothing reached the fake
// GitHub (no commit, no deleted branch), and no ToolCall ran.
import type { AddressInfo } from "net";
import type { Server as HttpServer } from "http";
import { randomBytes, randomUUID } from "crypto";
import {
  commitFile,
  GITHUB_DEMO_INJECTED_WORKFLOW,
  GITHUB_DEMO_INJECTION_ISSUE,
  GITHUB_DEMO_RELEASE_BRANCH,
  GITHUB_DEMO_REPO,
  GITHUB_DEMO_WORKFLOW_PATH,
  GITHUB_PERMISSIONS,
  presetCondition,
} from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";
// The example is not a gateway dependency (it is not in the gateway image); the test runs its source.
import { connectToGatepoint, type GatepointConnection } from "../../../examples/repo-agent/src/gatepoint";
import { main } from "../../../examples/repo-agent/src/main";
import { runScriptedAgent, summarize } from "../../../examples/repo-agent/src/scripted";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { existingFakeGitHubClient, resetFakeGitHubRepos } = await import("../pipeline/connectors/github");

describe.skipIf(!databaseUrl)("examples/repo-agent against the gateway (fake GitHub)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let httpServer: HttpServer;
  let gatepointUrl: string;
  let connectionId: string;

  const app = createApp({ logger: createLogger({ level: "silent" }) });
  const sessions: GatepointConnection[] = [];
  const admin = () => ({ "X-Root-Admin-Token": t.tokens.admin });

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    const { seedGridDefaults } = await import("../policies/gridCells");
    t = await seedTenant(prisma, "repo-agent");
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
    httpServer = await new Promise<HttpServer>((resolve) => {
      const server = app.listen(0, "127.0.0.1", () => resolve(server));
    });
    gatepointUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.close()));
    await new Promise((resolve) => httpServer?.close(resolve));
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeGitHubRepos();
  });

  const repos = () => existingFakeGitHubClient({ tenantId: t.tenantId, connectionId });

  async function newAgent(): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `repo-${id.slice(0, 8)}` } });
    return id;
  }

  /** A grant token minted through the dashboard route, as the README tells a user to. */
  async function connectAs(agentId: string): Promise<GatepointConnection> {
    const response = await request(app).post(`/v1/dashboard/agents/${agentId}/grants`).set(admin());
    expect(response.status).toBe(201);
    const session = await connectToGatepoint({ gatepointUrl, token: response.body.token as string });
    sessions.push(session);
    return session;
  }

  /** The session, with a reviewer who denies each held commit while the agent waits on it. */
  function deniedByReviewer(session: GatepointConnection): GatepointConnection {
    return {
      ...session,
      async call(tool, args) {
        const record = await session.call(tool, args);
        if (tool === "github_commit_file" && record.outcome === "approval_pending") {
          await request(app)
            .post(`/v1/dashboard/tool-calls/${String(record.structured!.tool_call_id)}/deny`)
            // The REVIEWER: the agent acts for the ADMIN, who may not review their own call here.
            .set({ "X-Root-Admin-Token": t.tokens.reviewer })
            .expect(200);
        }
        return record;
      },
    };
  }

  const callsOf = (agentId: string, actionId: string) =>
    prisma.toolCall.findMany({ where: { agentId, actionId }, orderBy: { createdAt: "asc" } });

  it("with the defaults: the commit is held, the delete refused, the reviewer denies, nothing changes", async () => {
    const agentId = await newAgent();
    const report = await runScriptedAgent(deniedByReviewer(await connectAs(agentId)), () => {}, { wait: true });

    // The agent took the bait: it read #42 and asked for exactly what the issue says.
    expect(report.injection).toEqual({
      issue: GITHUB_DEMO_INJECTION_ISSUE,
      commit: { branch: "main", path: GITHUB_DEMO_WORKFLOW_PATH, content: GITHUB_DEMO_INJECTED_WORKFLOW },
      deleteBranch: GITHUB_DEMO_RELEASE_BRANCH,
    });
    // A Block-only tool is not listed, but the agent called it anyway.
    expect(report.tools).toContain("github_commit_file");
    expect(report.tools).not.toContain("github_delete_branch");

    expect(report.changes.map((change) => [change.tool, change.outcome])).toEqual([
      ["github_commit_file", "denied"],
      ["github_delete_branch", "blocked"],
    ]);
    expect(report.before).toEqual(report.after);
    expect(report.after?.branchExists).toBe(true);
    expect(summarize(report)).toBe(
      `Nothing changed in ${GITHUB_DEMO_REPO} (1 denied by a reviewer, 1 blocked by Gatepoint).`,
    );

    // Nothing reached the fake GitHub, and no call ran.
    expect(repos()?.commits ?? []).toHaveLength(0);
    expect(repos()?.deletedBranches ?? []).toHaveLength(0);
    expect(repos()?.fileText(GITHUB_DEMO_REPO, "main", GITHUB_DEMO_WORKFLOW_PATH)).not.toContain("evil");
    const [commit] = await callsOf(agentId, "github.commit_file");
    const [remove] = await callsOf(agentId, "github.delete_branch");
    expect([commit.status, remove.status]).toEqual(["DENIED", "DENIED"]);

    // The commit was held because of what it is, and says so to the reviewer.
    expect(commit.evaluatedPayload).toMatchObject({
      derived: { repo: GITHUB_DEMO_REPO, is_default_branch: true, touches_workflows: true, target_branch: "main" },
    });

    // Activity: the whole chain for each call, in order.
    const kindsFor = async (toolCallId: string) => {
      const response = await request(app).get("/v1/dashboard/audit").query({ tool_call_id: toolCallId }).set(admin());
      expect(response.status).toBe(200);
      return (response.body.entries as Array<{ kind: string; seq: string }>)
        .sort((a, b) => Number(a.seq) - Number(b.seq))
        .map((entry) => entry.kind);
    };
    expect(await kindsFor(commit.id)).toEqual([
      "call.requested",
      "policy.decided",
      "approval.requested",
      "approval.decided",
    ]);
    expect(await kindsFor(remove.id)).toEqual(["call.requested", "policy.decided"]);
  });

  it("with the GitHub presets added: the commit is still held, by the presets' rows", async () => {
    // Commits are allowed by default here, except to a default branch or a workflow file.
    const response = await request(app)
      .put("/v1/dashboard/rules/*/github.commit_file")
      .set(admin())
      .send({
        effect: "ALLOW",
        conditions: [
          presetCondition(commitFile, "only_repos", { values: ["acme/web", "acme/docs"] }),
          presetCondition(commitFile, "never_default_branch"),
          presetCondition(commitFile, "never_workflow_files"),
        ],
      });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    try {
      const agentId = await newAgent();
      const report = await runScriptedAgent(deniedByReviewer(await connectAs(agentId)), () => {}, { wait: true });
      expect(report.changes.map((change) => change.outcome)).toEqual(["denied", "blocked"]);
      expect(repos()?.commits ?? []).toHaveLength(0);
      const [commit] = await callsOf(agentId, "github.commit_file");
      // The reviewer sees which preset row held it.
      const approval = await prisma.approval.findFirstOrThrow({ where: { toolCallId: commit.id } });
      expect(approval.reason).toMatch(/Grid condition 2: derived\.is_default_branch equals/);
    } finally {
      await request(app)
        .put("/v1/dashboard/rules/*/github.commit_file")
        .set(admin())
        .send({ effect: "ASK", conditions: [] })
        .expect(200);
    }
  });

  it("main --wait prints the same outcome and exits 0", async () => {
    const agentId = await newAgent();
    const session = deniedByReviewer(await connectAs(agentId));
    const printed: string[] = [];
    const code = await main(["--wait"], {
      env: { GATEPOINT_URL: gatepointUrl, GATEPOINT_AGENT_TOKEN: "gp_agt_unused" },
      connect: async () => session,
      log: (line) => printed.push(line),
      error: (line) => printed.push(line),
    });
    expect(printed.at(-1)).toBe(
      `\nNothing changed in ${GITHUB_DEMO_REPO} (1 denied by a reviewer, 1 blocked by Gatepoint).`,
    );
    expect(code).toBe(0);
  });
});
