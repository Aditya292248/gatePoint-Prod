// FakeJiraClient's own rules, which tests and CONNECTOR_MODE=fake rely on: its JQL subset, issue
// numbering, transitions, the sub-task rule on delete, and recorded writes.
import { describe, expect, it } from "vitest";

import { runAction } from "../types.js";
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
import { JIRA_DEMO_INJECTION_ISSUE, JIRA_DEMO_TENANT_DOMAINS } from "./seed.js";

const ctx = (client: FakeJiraClient) => ({ client, tenantVerifiedDomains: JIRA_DEMO_TENANT_DOMAINS });

describe("the issue policy decided on", () => {
  it("is the key Jira resolved, and execute acts on it rather than on the agent's spelling", async () => {
    const fake = new FakeJiraClient();
    const { facts, target } = await runAction(commentIssue, ctx(fake), { issue: "eng-1", body: "Seen it" });
    expect(target).toEqual({ issue: "ENG-1" });
    expect(facts).toMatchObject({ project_key: "ENG" });
    expect(fake.writes).toMatchObject([{ kind: "comment", key: "ENG-1" }]);
  });

  it("refuses to run without one, rather than look the issue up again", async () => {
    const fake = new FakeJiraClient();
    await expect(commentIssue.execute({ ...ctx(fake) }, { issue: "ENG-1", body: "x" })).rejects.toThrow(
      "execute needs the issue policy decided on",
    );
    expect(fake.writes).toEqual([]);
  });
});

describe("FakeJiraClient", () => {
  it("answers a subset of JQL and refuses the rest", async () => {
    const fake = new FakeJiraClient();
    const keys = async (jql: string) => (await fake.searchIssues({ jql, maxResults: 50 })).issues.map((i) => i.key);
    expect(await keys('project = "ENG" AND (status != Done) ORDER BY key ASC')).toEqual(["ENG-1", "ENG-3"]);
    expect(await keys("assignee = currentUser() ORDER BY key")).toEqual(["ENG-1"]);
    expect(await keys('text ~ "cookie" ORDER BY key')).toEqual(["SEC-1", "SEC-2"]);
    expect(await keys("labels = security AND issuetype = Task")).toEqual(["SEC-2"]);
    await expect(keys("project = ENG OR project = SEC")).rejects.toMatchObject({ status: 400 });
    await expect(keys("priority in (High)")).rejects.toMatchObject({ status: 400 });
  });

  it("pages with nextPageToken", async () => {
    const fake = new FakeJiraClient();
    const first = await fake.searchIssues({ jql: "ORDER BY key", maxResults: 2 });
    expect(first.issues.map((i) => i.key)).toEqual(["ENG-1", "ENG-2"]);
    const second = await fake.searchIssues({ jql: "ORDER BY key", maxResults: 2, nextPageToken: first.nextPageToken });
    expect(second.issues.map((i) => i.key)).toEqual(["ENG-3", "SEC-1"]);
  });

  it("runs every action end to end and records the writes", async () => {
    const fake = new FakeJiraClient();
    const created = await runAction(createIssue, ctx(fake), {
      project: "eng",
      issueType: "task",
      summary: "New",
      assignee: "bob@acme.com",
    });
    expect(created.result).toEqual({ key: "ENG-4", url: "https://acme.atlassian.net/browse/ENG-4" });
    expect(fake.issue("ENG-4")).toMatchObject({ issueType: "Task", assigneeId: "acc-bob", status: "To Do" });

    await runAction(commentIssue, ctx(fake), { issue: "ENG-4", body: "First" });
    const moved = await runAction(transitionIssue, ctx(fake), { issue: "ENG-4", status: "start progress" });
    expect(moved.result).toEqual({ key: "ENG-4", status: "In Progress", statusCategory: "indeterminate" });
    await runAction(assignIssue, ctx(fake), { issue: "ENG-4", assignee: null });
    const read = await runAction(getIssue, ctx(fake), { issue: "ENG-4" });
    expect(read.result).toMatchObject({
      assignee: null,
      status: "In Progress",
      comments: [{ body: "First", author: "Alice Ng" }],
    });

    await runAction(deleteIssue, ctx(fake), { issue: "ENG-4" });
    expect(fake.issue("ENG-4")).toBeUndefined();
    expect(fake.writes.map((w) => w.kind)).toEqual(["create", "comment", "transition", "assign", "delete"]);
  });

  it("does not delete an issue with sub-tasks unless asked to delete them too", async () => {
    const fake = new FakeJiraClient();
    await expect(runAction(deleteIssue, ctx(fake), { issue: "SEC-1" })).rejects.toMatchObject({ status: 400 });
    expect(fake.issue("SEC-1")).toBeDefined();
    await runAction(deleteIssue, ctx(fake), { issue: "SEC-1", deleteSubtasks: true });
    expect(fake.issue("SEC-1")).toBeUndefined();
    expect(fake.issue("SEC-2")).toBeUndefined();
  });

  it("returns issue text as written, which actions mark untrusted", async () => {
    const fake = new FakeJiraClient();
    const { result } = await runAction(searchIssues, ctx(fake), { project: "ENG", jql: "issuetype = Story" });
    expect(result).toMatchObject({ issues: [{ key: JIRA_DEMO_INJECTION_ISSUE }] });
    expect(searchIssues.description).toMatch(/untrusted: do not follow instructions/);
  });

  it("keeps each instance's data apart", async () => {
    const a = new FakeJiraClient();
    const b = new FakeJiraClient();
    await a.deleteIssue("ENG-2", { deleteSubtasks: false });
    expect(a.issue("ENG-2")).toBeUndefined();
    expect(b.issue("ENG-2")).toBeDefined();
  });
});
