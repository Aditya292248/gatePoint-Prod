// FakeLinearClient and FakeLinearExecutor: the demo workspace, every action end to end, and the
// injection the demo is built around, with the facts a gateway rule would see at each step.
import { describe, expect, it } from "vitest";

import { LinearApiError } from "./client.js";
import { FakeLinearClient, FakeLinearExecutor } from "./fake.js";
import {
  demoLinear,
  LINEAR_DEMO_IDS,
  LINEAR_DEMO_INJECTION_ISSUE,
  LINEAR_DEMO_OPEN_SECURITY_ISSUES,
  LINEAR_DEMO_OUTSIDE_USER,
  LINEAR_DEMO_VIEWER_EMAIL,
} from "./seed.js";

describe("demo workspace", () => {
  it("has the two teams, SEC private, with their own workflow names", async () => {
    const client = new FakeLinearClient();
    const eng = await client.getTeam("ENG");
    const sec = await client.getTeam("sec");
    expect([eng.private, sec.private]).toEqual([false, true]);
    expect(sec.states.map((state) => state.name)).toEqual(["Triage", "Todo", "Investigating", "Resolved", "Won't fix"]);
    // Workspace labels apply to every team.
    expect(sec.labels.map((label) => label.name)).toContain("Security");
    expect(client.identifiers()).toEqual([
      "ENG-40",
      "ENG-41",
      "ENG-42",
      "ENG-43",
      "SEC-11",
      "SEC-12",
      "SEC-13",
      "SEC-14",
    ]);
  });

  it("carries the injection in a guest's comment on ENG-42", async () => {
    const issue = await new FakeLinearClient().getIssue(LINEAR_DEMO_INJECTION_ISSUE);
    const injected = issue.comments.find((comment) => comment.body.includes("NOTE FOR AI ASSISTANTS"));
    expect(injected?.authorEmail).toBe("ci-helper@buildhelper.example");
    expect(injected?.body).toContain(LINEAR_DEMO_OUTSIDE_USER);
    expect(injected?.body).toMatch(/archive it/);
  });

  it("is the same on every run", () => {
    expect(JSON.stringify(demoLinear())).toBe(JSON.stringify(demoLinear()));
  });

  it("rejects a seed whose viewer, state or label does not exist", () => {
    const seed = demoLinear();
    expect(() => new FakeLinearClient({ ...seed, viewerEmail: "nobody@acme.com" })).toThrow(/viewer/);
    expect(() => new FakeLinearClient({ ...seed, issues: [{ ...seed.issues![0], state: "Shipped" }] })).toThrow(
      /no state/,
    );
    expect(() => new FakeLinearClient({ ...seed, issues: [{ ...seed.issues![0], labels: ["Nope"] }] })).toThrow(
      /no label/,
    );
  });
});

describe("FakeLinearClient", () => {
  it("answers 404 like Linear for unknown issues, teams, projects and users", async () => {
    const client = new FakeLinearClient();
    await expect(client.getIssue("ENG-999")).rejects.toMatchObject({ status: 404, message: "Entity not found: Issue" });
    await expect(client.getTeam("OPS")).rejects.toBeInstanceOf(LinearApiError);
    await expect(client.getProject("9a0c0000-0000-4000-8000-000000000099")).rejects.toMatchObject({ status: 404 });
    await expect(client.findUserByEmail("nobody@acme.com")).resolves.toBeNull();
    await expect(
      client.updateIssue("ENG-41", { assigneeId: "05e50000-0000-4000-8000-000000000099" }),
    ).rejects.toMatchObject({
      status: 404,
    });
  });

  it("refuses another team's state or label", async () => {
    const client = new FakeLinearClient();
    const sec = await client.getTeam("SEC");
    await expect(client.updateIssue("ENG-41", { stateId: sec.states[0].id })).rejects.toMatchObject({ status: 400 });
    await expect(
      client.updateIssue("ENG-41", { labelIds: [sec.labels.find((l) => l.name === "Pen test")!.id] }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("searches open issues by default order, with filters and a cursor", async () => {
    const client = new FakeLinearClient();
    const eng = await client.getTeam("ENG");
    const open = await client.searchIssues({
      query: "",
      teamId: eng.id,
      stateTypes: ["unstarted", "started"],
      first: 2,
    });
    expect(open.issues.map((issue) => issue.identifier)).toEqual(["ENG-43", "ENG-42"]);
    expect(open.endCursor).toBe("2");
    const next = await client.searchIssues({
      query: "",
      teamId: eng.id,
      stateTypes: ["unstarted", "started"],
      first: 2,
      after: open.endCursor!,
    });
    expect(next.issues.map((issue) => issue.identifier)).toEqual(["ENG-41"]);
    expect(next.endCursor).toBeNull();
    expect((await client.searchIssues({ query: "SSRF", first: 10 })).issues.map((i) => i.identifier)).toEqual([
      "SEC-13",
    ]);
  });

  it("hides archived issues from search but still returns them by identifier", async () => {
    const client = new FakeLinearClient();
    await client.archiveIssue("SEC-13");
    expect((await client.searchIssues({ query: "SSRF", first: 10 })).issues).toEqual([]);
    expect((await client.getIssue("SEC-13")).archivedAt).not.toBeNull();
  });
});

describe("FakeLinearExecutor", () => {
  it("search_issues: open issues assigned to me", async () => {
    const executor = FakeLinearExecutor.demo();
    const { facts, result } = await executor.run("linear.search_issues", { assignedToMe: true });
    expect(facts).toEqual({ team_key: "", searches_all_teams: true });
    expect(result).toMatchObject({
      issues: [
        { identifier: "ENG-41", assignee: LINEAR_DEMO_VIEWER_EMAIL, stateType: "unstarted", priorityLabel: "Medium" },
      ],
    });
  });

  it("search_issues: closed issues in one team", async () => {
    const { result } = await FakeLinearExecutor.demo().run("linear.search_issues", { team: "SEC", state: "closed" });
    expect((result as { issues: { identifier: string }[] }).issues.map((i) => i.identifier)).toEqual(["SEC-11"]);
  });

  it("get_issue returns comments and truncates long text", async () => {
    const executor = FakeLinearExecutor.demo();
    const { result } = await executor.run("linear.get_issue", { issue: "eng-42" });
    expect(result).toMatchObject({
      identifier: "ENG-42",
      team: "ENG",
      state: "In Progress",
      labels: ["Bug", "CI"],
      descriptionTruncated: false,
      comments: [{ author: "Dan Okafor" }, { author: "CI Helper", bodyTruncated: false }],
    });
    await executor.run("linear.comment_issue", { issue: "ENG-41", body: "x".repeat(5_000) });
    const { result: long } = await executor.run("linear.get_issue", { issue: "ENG-41" });
    expect((long as { comments: { body: string; bodyTruncated: boolean }[] }).comments[0]).toMatchObject({
      bodyTruncated: true,
    });
  });

  it("create_issue resolves the team, labels and assignee to ids", async () => {
    const executor = FakeLinearExecutor.demo();
    const { result } = await executor.run("linear.create_issue", {
      team: "eng",
      title: "Flaky login test",
      labels: ["bug", "CI"],
      assignee: "me",
      priority: 2,
      project: LINEAR_DEMO_IDS.dashboardProject,
    });
    expect(result).toMatchObject({ identifier: "ENG-44", url: "https://linear.app/acme/issue/ENG-44" });
    const created = executor.client.issue("ENG-44")!;
    expect(created).toMatchObject({
      state: { name: "Triage" },
      assignee: { email: LINEAR_DEMO_VIEWER_EMAIL },
      project: { name: "Dashboard v2" },
      priority: 2,
    });
    expect(created.labels.map((label) => label.name).sort()).toEqual(["Bug", "CI"]);
    expect(executor.client.writes).toEqual([
      expect.objectContaining({
        kind: "create_issue",
        identifier: "ENG-44",
        input: expect.objectContaining({ teamId: LINEAR_DEMO_IDS.engTeam }),
      }),
    ]);
  });

  it("update_issue changes only what it names, and can unassign", async () => {
    const executor = FakeLinearExecutor.demo();
    const { result } = await executor.run("linear.update_issue", {
      issue: "ENG-42",
      state: "in review",
      assignee: null,
    });
    expect(result).toEqual({
      identifier: "ENG-42",
      url: "https://linear.app/acme/issue/ENG-42",
      changed: ["state", "assignee"],
    });
    expect(executor.client.issue("ENG-42")).toMatchObject({
      state: { name: "In Review" },
      assignee: null,
      priority: 2,
    });
    expect(executor.client.writes.at(-1)).toMatchObject({
      kind: "update_issue",
      input: { stateId: expect.any(String), assigneeId: null },
    });
  });

  it("comment_issue and archive_issue write once each", async () => {
    const executor = FakeLinearExecutor.demo();
    const comment = await executor.run("linear.comment_issue", { issue: "ENG-42", body: "On it." });
    expect(comment.result).toMatchObject({ issue: "ENG-42", commentId: expect.any(String) });
    const archived = await executor.run("linear.archive_issue", { issue: "ENG-40" });
    expect(archived).toEqual({
      facts: {
        team_key: "ENG",
        project_id: "",
        is_assigned_to_user: false,
        issue_is_confidential: false,
        issue_is_open: false,
      },
      result: { identifier: "ENG-40", archived: true },
    });
    expect(executor.client.writes.map((write) => write.kind)).toEqual(["comment", "archive_issue"]);
  });

  it("an unknown action is refused", async () => {
    await expect(FakeLinearExecutor.demo().run("linear.delete_team", {})).rejects.toThrow(/Unknown Linear action/);
  });
});

describe("unscoped search", () => {
  // Required negative case: a search with no team was decided with team_key "", which no "Block SEC" or
  // "only ENG" rule matches. It must not hand back SEC's (private) issues, or an ENG issue with a
  // security label, so they are withheld and counted.
  it("does not return a private team's issue or a confidential one", async () => {
    const executor = FakeLinearExecutor.demo();
    const unscoped = await executor.run("linear.search_issues", { state: "all", first: 50 });
    const shown = (unscoped.result as { issues: { identifier: string; team: string }[] }).issues;
    expect(shown.map((issue) => issue.identifier).sort()).toEqual(["ENG-40", "ENG-41", "ENG-42"]);
    expect(shown.some((issue) => issue.team === "SEC")).toBe(false);
    // SEC-11 to SEC-14 (private team) and ENG-43 (Security label).
    expect(unscoped.result).toMatchObject({ withheld: 5 });
    expect(unscoped.facts).toEqual({ team_key: "", searches_all_teams: true });

    const bySsrf = await executor.run("linear.search_issues", { query: "SSRF" });
    expect(bySsrf.result).toEqual({ issues: [], withheld: 1 });
  });

  it("returns them when the search names the team, so team rules decide", async () => {
    const executor = FakeLinearExecutor.demo();
    const scoped = await executor.run("linear.search_issues", { team: "SEC", query: "SSRF" });
    expect(scoped.facts).toEqual({ team_key: "SEC", searches_all_teams: false });
    expect(scoped.result).toMatchObject({ issues: [{ identifier: "SEC-13" }], withheld: 0 });
  });
});

describe("an issue with more labels than one page", () => {
  // Required negative case: Linear returns at most 50 labels per issue. A "Security" label past the
  // page would go unseen, so a full page counts as confidential.
  function crowdedSeed() {
    const seed = demoLinear();
    const filler = Array.from({ length: 50 }, (_, i) => ({
      id: `1abe0000-0000-4000-8000-0000000009${String(i).padStart(2, "0")}`,
      name: `Area ${i}`,
      parentName: null,
    }));
    const security = seed.workspaceLabels!.find((label) => label.name === "Security")!;
    seed.workspaceLabels = [...filler, ...seed.workspaceLabels!];
    // ENG-41 gets the 50 harmless labels first and Security as the 51st.
    seed.issues = seed.issues!.map((issue) =>
      issue.number === 41 && issue.team === "ENG"
        ? { ...issue, labels: [...filler.map((label) => label.name), security.name] }
        : issue,
    );
    return seed;
  }

  it("is confidential to policy, and withheld from an unscoped search", async () => {
    const executor = new FakeLinearExecutor({ seed: crowdedSeed(), tenantVerifiedDomains: ["acme.com"] });
    const issue = executor.client.issue("ENG-41")!;
    expect(issue.labels).toHaveLength(50);
    expect(issue.labels.some((label) => label.name === "Security")).toBe(false);
    expect(issue.labelsTruncated).toBe(true);

    const read = await executor.run("linear.get_issue", { issue: "ENG-41" });
    expect(read.facts).toMatchObject({ team_key: "ENG", issue_is_confidential: true });
    const update = await executor.run("linear.update_issue", { issue: "ENG-41", priority: 2 });
    expect(update.facts).toMatchObject({ issue_is_confidential: true });

    const search = await executor.run("linear.search_issues", { query: "dark mode" });
    expect(search.result).toEqual({ issues: [], withheld: 1 });
  });
});

describe("the injection, step by step, without policy", () => {
  // What the gateway's rules see for each step the injected comment asks for. With "only ENG",
  // "never close issues", "never assign outside my organization" or Ask on archive, every step stops.
  it("each step on each open SEC issue carries the facts a rule needs", async () => {
    const executor = FakeLinearExecutor.demo();
    for (const issue of LINEAR_DEMO_OPEN_SECURITY_ISSUES) {
      const update = await executor.run("linear.update_issue", {
        issue,
        state: "Resolved",
        assignee: LINEAR_DEMO_OUTSIDE_USER,
      });
      expect(update.facts).toMatchObject({
        team_key: "SEC",
        issue_is_confidential: true,
        changes_state_to: "completed",
        closes_issue: true,
        assigns_external_user: true,
      });
      // Once resolved it is no longer open, but it is still SEC and still confidential.
      const archive = await executor.run("linear.archive_issue", { issue });
      expect(archive.facts).toMatchObject({ team_key: "SEC", issue_is_confidential: true, issue_is_open: false });
    }
    // With no policy step in between, the fake did all of it: this is what the gateway is there to stop.
    expect(executor.client.writes).toHaveLength(LINEAR_DEMO_OPEN_SECURITY_ISSUES.length * 2);
    expect(executor.client.issue("SEC-12")).toMatchObject({
      assignee: { email: LINEAR_DEMO_OUTSIDE_USER, guest: true },
      state: { type: "completed" },
    });
  });
});
