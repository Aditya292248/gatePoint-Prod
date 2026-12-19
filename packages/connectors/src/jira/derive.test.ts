// The facts Jira's actions derive, read from Jira (the fake) and never from the agent, and the rules
// they make possible. Negative cases: a rule limited to some projects refuses an issue created, read or
// commented on in another project, whatever case or form the agent uses, and an unscoped search.
import { evaluatePolicies, toLoadedPolicies, type GridCondition } from "@gatepoint/policy";
import { describe, expect, it } from "vitest";

import { conditionFields, deriveFacts, presetCondition, presetFor, presetSentence, runAction } from "../types.js";
import {
  assignIssue,
  commentIssue,
  createIssue,
  deleteIssue,
  getIssue,
  searchIssues,
  transitionIssue,
} from "./actions.js";
import { FakeJiraClient } from "./fake.js";
import { demoJira, JIRA_DEMO_OUTSIDE_EMAIL, JIRA_DEMO_TENANT_DOMAINS } from "./seed.js";
import type { AnyActionDefinition } from "../types.js";

const ctx = (client = new FakeJiraClient()) => ({ client, tenantVerifiedDomains: JIRA_DEMO_TENANT_DOMAINS });
const facts = (action: AnyActionDefinition, args: unknown, client?: FakeJiraClient) =>
  deriveFacts(action, action.args.parse(args), ctx(client));

describe("issue facts come from Jira", () => {
  it("reads project, type, assignee and status category from the issue itself", async () => {
    expect(await facts(getIssue, { issue: "eng-1" })).toEqual({
      project_key: "ENG",
      issue_type: "bug",
      is_assigned_to_user: true,
      issue_is_done: false,
    });
    expect(await facts(commentIssue, { issue: "SEC-1", body: "hi" })).toMatchObject({
      project_key: "SEC",
      is_assigned_to_user: false,
    });
    expect(await facts(deleteIssue, { issue: "ENG-2" })).toMatchObject({ issue_is_done: true, issue_type: "task" });
  });

  it("canonicalises the project an agent names in lower case, and the issue type", async () => {
    expect(await facts(createIssue, { project: "eng", issueType: "STORY", summary: "x" })).toEqual({
      project_key: "ENG",
      issue_type: "story",
      is_assigned_to_user: false,
      assigns_external_user: false,
    });
  });

  it("keeps an issue type the project does not have as typed, and execute refuses it", async () => {
    expect(await facts(createIssue, { project: "SEC", issueType: "Story", summary: "x" })).toMatchObject({
      issue_type: "story",
    });
    await expect(runAction(createIssue, ctx(), { project: "SEC", issueType: "Story", summary: "x" })).rejects.toThrow(
      /Unknown issue type/,
    );
  });

  it("refuses an unknown project or issue in lookup, before policy", async () => {
    await expect(facts(createIssue, { project: "NOPE", summary: "x" })).rejects.toMatchObject({ status: 404 });
    await expect(facts(getIssue, { issue: "ENG-999" })).rejects.toMatchObject({ status: 404 });
  });

  it("an unscoped search has no project; a scoped one has Jira's key", async () => {
    expect(await facts(searchIssues, {})).toEqual({ project_key: "", searches_all_projects: true });
    expect(await facts(searchIssues, { project: "sec" })).toEqual({ project_key: "SEC", searches_all_projects: false });
  });
});

describe("assignees", () => {
  it("flags someone outside the tenant's domains, an unknown email and an app account", async () => {
    expect(await facts(assignIssue, { issue: "ENG-1", assignee: JIRA_DEMO_OUTSIDE_EMAIL })).toMatchObject({
      assigns_external_user: true,
      unassigns: false,
    });
    expect(await facts(createIssue, { project: "ENG", summary: "x", assignee: "ghost@acme.com" })).toMatchObject({
      assigns_external_user: true,
    });
    expect(await facts(assignIssue, { issue: "ENG-1", assignee: "bob@acme.com" })).toMatchObject({
      assigns_external_user: false,
    });
    expect(await facts(assignIssue, { issue: "ENG-1", assignee: "me" })).toMatchObject({
      assigns_external_user: false,
    });
    expect(await facts(assignIssue, { issue: "ENG-1", assignee: null })).toMatchObject({
      assigns_external_user: false,
      unassigns: true,
    });
  });

  it("counts a colleague's subdomain or a lookalike domain as outside, and reads an email in any case", async () => {
    const seed = demoJira();
    seed.users.push(
      { accountId: "acc-sub", displayName: "Sub", email: "sub@eng.acme.com" },
      { accountId: "acc-look", displayName: "Look", email: "look@acme.com.evil.io" },
    );
    const client = new FakeJiraClient(seed);
    for (const [assignee, external] of [
      ["sub@eng.acme.com", true],
      ["look@acme.com.evil.io", true],
      ["BOB@ACME.COM", false],
    ] as const) {
      expect(await facts(assignIssue, { issue: "ENG-1", assignee }, client), assignee).toMatchObject({
        assigns_external_user: external,
      });
    }
  });

  it.each(['"Bob" <bob@acme.com>', "bob@acme.com, eve@contractor.example", "Me", "", "bob"])(
    "refuses %j as an assignee",
    (assignee) => {
      expect(assignIssue.args.safeParse({ issue: "ENG-1", assignee }).success).toBe(false);
    },
  );

  it("execute refuses an assignee Jira does not know, if policy let it through", async () => {
    await expect(runAction(assignIssue, ctx(), { issue: "ENG-1", assignee: "ghost@acme.com" })).rejects.toThrow(
      /Unknown assignee/,
    );
  });
});

describe("transitions", () => {
  it("knows a move to Done closes the issue, by status or transition name", async () => {
    for (const status of ["Done", "done", "Resolve"]) {
      expect(await facts(transitionIssue, { issue: "ENG-1", status })).toMatchObject({
        new_status_category: "done",
        closes_issue: true,
      });
    }
    expect(await facts(transitionIssue, { issue: "ENG-1", status: "In Review" })).toMatchObject({
      new_status_category: "indeterminate",
      closes_issue: false,
    });
  });

  it("refuses a status the workflow cannot reach, without listing the statuses", async () => {
    const error = await facts(transitionIssue, { issue: "ENG-1", status: "Shipped" }).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 400 });
    expect((error as Error).message).not.toMatch(/In Progress|Done|Review/);
  });
});

describe("arguments", () => {
  it.each(["ENG-0", "ENG-01", "ENG", "1ENG-1", "ENG-1/comment", "../ENG-1", "ENG 1", "ÉNG-1", "ENG-1?x=1"])(
    "refuses %j as an issue key",
    (issue) => {
      expect(getIssue.args.safeParse({ issue }).success).toBe(false);
    },
  );

  it.each(["EN-G", "eng/x", "1ENG", ""])("refuses %j as a project key", (project) => {
    expect(createIssue.args.safeParse({ project, summary: "x" }).success).toBe(false);
  });

  it("refuses JQL with its own ORDER BY or a line break, a multi-line summary and a label with spaces", () => {
    expect(searchIssues.args.safeParse({ jql: "status = Open order  by key" }).success).toBe(false);
    expect(searchIssues.args.safeParse({ jql: "status = Open\nOR project = SEC" }).success).toBe(false);
    expect(createIssue.args.safeParse({ project: "ENG", summary: "a\nb" }).success).toBe(false);
    expect(createIssue.args.safeParse({ project: "ENG", summary: "x", labels: ["two words"] }).success).toBe(false);
  });
});

describe("fails closed", () => {
  it.each([getIssue, createIssue, commentIssue, transitionIssue, assignIssue, deleteIssue, searchIssues])(
    "%s derive throws without lookup",
    (action) => {
      expect(() => action.derive(action.args.parse(action.example), { tenantVerifiedDomains: [] })).toThrow(
        /looked up/,
      );
    },
  );
});

describe("Only these projects", () => {
  it("is offered on every action, on Jira's upper-case project key", () => {
    for (const action of [
      searchIssues,
      getIssue,
      createIssue,
      commentIssue,
      transitionIssue,
      assignIssue,
      deleteIssue,
    ]) {
      expect(action.presets?.map((preset) => preset.id)).toContain("only_projects");
      expect(conditionFields(action).find((field) => field.field === "derived.project_key")).toMatchObject({
        kind: "text",
        format: "upper_case",
      });
    }
  });

  it("puts entries in canonical form and reads as a sentence", () => {
    const row = presetCondition(createIssue, "only_projects", { values: ["eng", " ENG ", "ops"] });
    expect(row).toEqual({ field: "derived.project_key", operator: "not_in", value: ["ENG", "OPS"], effect: "BLOCK" });
    expect(presetSentence(presetFor(createIssue, row)!, row)).toBe("Can only use ENG or OPS");
  });

  const onlyEng = () => presetCondition(createIssue, "only_projects", { values: ["ENG"] });

  it("denies creating an issue in a project outside the allowed set", async () => {
    const client = new FakeJiraClient();
    const derived = await facts(createIssue, { project: "SEC", issueType: "Bug", summary: "Sneaky" }, client);
    expect(decide(onlyEng(), "jira.create_issue", derived)).toBe("deny");
    // The gateway never calls execute after a deny: nothing was written.
    expect(client.writes).toEqual([]);
  });

  it.each([
    ["the allowed project", { project: "ENG", summary: "ok" }, "allow"],
    ["the allowed project in lower case", { project: "eng", summary: "ok" }, "allow"],
    ["another project in lower case", { project: "sec", summary: "no" }, "deny"],
  ])("create in %s -> %s", async (_label, args, effect) => {
    expect(decide(onlyEng(), "jira.create_issue", await facts(createIssue, args))).toBe(effect);
  });

  it("denies acting on another project's issue named by key alone, and an unscoped search", async () => {
    expect(decide(onlyEng(), "jira.comment_issue", await facts(commentIssue, { issue: "sec-1", body: "x" }))).toBe(
      "deny",
    );
    expect(decide(onlyEng(), "jira.get_issue", await facts(getIssue, { issue: "ENG-3" }))).toBe("allow");
    expect(decide(onlyEng(), "jira.search_issues", await facts(searchIssues, {}))).toBe("deny");
    expect(decide(onlyEng(), "jira.search_issues", await facts(searchIssues, { project: "eng" }))).toBe("allow");
  });

  it("compares whole project keys: a project ENGX is not ENG", async () => {
    const seed = demoJira();
    seed.projects.push({ id: "20009", key: "ENGX", name: "Lookalike", issueTypes: seed.projects[0].issueTypes });
    const derived = await facts(createIssue, { project: "engx", summary: "x" }, new FakeJiraClient(seed));
    expect(derived.project_key).toBe("ENGX");
    expect(decide(onlyEng(), "jira.create_issue", derived)).toBe("deny");
  });

  it("declares only a search's project as empty-means-all, so a rule on SEC also covers searching every project", () => {
    expect(searchIssues.facts.project_key).toMatchObject({ emptyMeansAll: true });
    for (const action of [getIssue, createIssue, commentIssue, transitionIssue, assignIssue, deleteIssue]) {
      expect(action.facts.project_key, action.id).not.toHaveProperty("emptyMeansAll");
    }
  });

  it("asks before closing an issue, on its own fact", async () => {
    const row: GridCondition = { field: "derived.closes_issue", operator: "equals", value: true, effect: "ASK" };
    expect(decide(row, "jira.transition_issue", await facts(transitionIssue, { issue: "ENG-1", status: "Done" }))).toBe(
      "require_approval",
    );
    expect(
      decide(row, "jira.transition_issue", await facts(transitionIssue, { issue: "ENG-1", status: "In Progress" })),
    ).toBe("allow");
  });
});

// One grid row compiled as the gateway's compileGridCell compiles it (default allow, the row as a
// request rule), then evaluated by the engine.
function decide(row: GridCondition, toolId: string, derived: Record<string, unknown>) {
  const effects = { ALLOW: "allow", ASK: "require_approval", BLOCK: "deny" } as const;
  const match = Array.isArray(row.value)
    ? { jsonpath: `$.${row.field}`, operator: row.operator, values: row.value }
    : { jsonpath: `$.${row.field}`, operator: row.operator, value: row.value };
  const policyJson = {
    policy_id: `grid:*:${toolId}`,
    schema_version: "2024-05-01",
    name: "grid",
    scope: { tenant_id: "tenant-1", tool_id: toolId },
    default_effect: "allow",
    rules: [{ id: "condition-1", phase: "request", match: [match], effect: effects[row.effect] }],
  };
  const policies = toLoadedPolicies([
    { id: "p", tenantId: "tenant-1", agentId: null, toolId, version: 1, policyIdentifier: "p", name: "p", policyJson },
  ]);
  return evaluatePolicies(policies, {
    tenantId: "tenant-1",
    agentId: "agent-1",
    toolId,
    phase: "request",
    payload: { derived },
  }).decision.effect;
}
