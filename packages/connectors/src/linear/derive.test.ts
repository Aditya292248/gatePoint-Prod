// Argument validation and the facts derive computes. Policies key on these facts ("only these teams",
// "never close issues", "never assign outside the organization"), so an argument that slips past them
// is a policy bypass.
import { describe, expect, it } from "vitest";

import { deriveFacts, runAction, type AnyActionDefinition } from "../types.js";
import {
  archiveIssue,
  commentIssue,
  createIssue,
  getIssue,
  hasConfidentialLabel,
  isAssigneeRef,
  isIssueRef,
  resolveState,
  searchIssues,
  updateIssue,
} from "./actions.js";
import { LinearApiError, type LinearClient } from "./client.js";
import { FakeLinearClient } from "./fake.js";
import {
  demoLinear,
  LINEAR_DEMO_IDS,
  LINEAR_DEMO_OUTSIDE_USER,
  LINEAR_DEMO_TENANT_DOMAINS,
  LINEAR_DEMO_VIEWER_EMAIL,
} from "./seed.js";

function setup(tenantVerifiedDomains: readonly string[] = LINEAR_DEMO_TENANT_DOMAINS) {
  const client = new FakeLinearClient(demoLinear());
  const facts = (action: AnyActionDefinition, rawArgs: unknown) =>
    deriveFacts(action, action.args.parse(rawArgs), { client, tenantVerifiedDomains });
  return { client, facts };
}

const SEC_12_ID = demoLinear().issues!.find((issue) => issue.team === "SEC" && issue.number === 12)!.id;

describe("argument schemas", () => {
  it("accepts an identifier or a UUID as the issue, and nothing else", () => {
    expect(isIssueRef("ENG-42")).toBe(true);
    expect(isIssueRef("sec-12")).toBe(true);
    expect(isIssueRef(SEC_12_ID)).toBe(true);
    for (const bad of [
      "ENG",
      "ENG-0",
      "ENG-",
      "-12",
      "ENG 12",
      "ENG-12/../SEC-1",
      "https://linear.app/acme/issue/ENG-1",
      "",
    ]) {
      expect(isIssueRef(bad), bad).toBe(false);
    }
    expect(getIssue.args.safeParse({ issue: "ENG-42", extra: 1 }).success).toBe(false);
  });

  it("takes the assignee as me or a bare email address", () => {
    expect(isAssigneeRef("me")).toBe(true);
    expect(isAssigneeRef("dan@acme.com")).toBe(true);
    for (const bad of ["Me", "dan", "Dan <dan@acme.com>", "dan@acme.com, sam@acme.com", "dan@acme.com\r\nx"]) {
      expect(isAssigneeRef(bad), bad).toBe(false);
    }
  });

  it("refuses an update that changes nothing, a priority outside 0-4 and a multi-line title", () => {
    expect(updateIssue.args.safeParse({ issue: "ENG-41" }).success).toBe(false);
    expect(updateIssue.args.safeParse({ issue: "ENG-41", priority: 5 }).success).toBe(false);
    expect(updateIssue.args.safeParse({ issue: "ENG-41", priority: 1.5 }).success).toBe(false);
    expect(updateIssue.args.safeParse({ issue: "ENG-41", assignee: null }).success).toBe(true);
    expect(createIssue.args.safeParse({ team: "ENG", title: "a\nb" }).success).toBe(false);
    expect(createIssue.args.safeParse({ team: "ENG/../SEC", title: "a" }).success).toBe(false);
    expect(createIssue.args.safeParse({ team: "ENG", title: "a", project: "Dashboard v2" }).success).toBe(false);
  });

  it("caps titles, bodies and labels, but takes any unicode", () => {
    expect(createIssue.args.safeParse({ team: "ENG", title: "x".repeat(256) }).success).toBe(false);
    expect(createIssue.args.safeParse({ team: "ENG", title: 'Ünïcødé 日本語 🎉 "quoted"' }).success).toBe(true);
    expect(commentIssue.args.safeParse({ issue: "ENG-1", body: "x".repeat(65_537) }).success).toBe(false);
    expect(commentIssue.args.safeParse({ issue: "ENG-1", body: "" }).success).toBe(false);
    const labels = Array.from({ length: 21 }, (_, i) => `l${i}`);
    expect(createIssue.args.safeParse({ team: "ENG", title: "x", labels }).success).toBe(false);
    expect(createIssue.args.safeParse({ team: "ENG", title: "x", labels: ["  "] }).success).toBe(false);
  });

  it("fills search defaults", () => {
    expect(searchIssues.args.parse({})).toEqual({ query: "", state: "open", assignedToMe: false, first: 10 });
  });
});

describe("issue facts", () => {
  // Required negative case: naming the issue by its human identifier, not its UUID, must still give
  // the team the issue is really in, or "only these teams" could be dodged by the way the issue is named.
  it("update_issue on SEC-12 by identifier derives team_key SEC, the same as by UUID", async () => {
    const { facts } = setup();
    const byIdentifier = await facts(updateIssue, { issue: "SEC-12", priority: 2 });
    const byLowercase = await facts(updateIssue, { issue: "sec-12", priority: 2 });
    const byUuid = await facts(updateIssue, { issue: SEC_12_ID, priority: 2 });
    expect(byIdentifier).toMatchObject({ team_key: "SEC", project_id: LINEAR_DEMO_IDS.hardeningProject });
    expect(byLowercase).toEqual(byIdentifier);
    expect(byUuid).toEqual(byIdentifier);
  });

  // Negative case: Security calls its done state "Resolved", and the agent spells it in lower case. A
  // rule that keys on the state type still sees the issue being closed.
  it("moving to a team's own name for done still closes the issue", async () => {
    const { facts } = setup();
    expect(await facts(updateIssue, { issue: "SEC-13", state: "resolved" })).toMatchObject({
      changes_state_to: "completed",
      closes_issue: true,
    });
    expect(await facts(updateIssue, { issue: "SEC-13", state: "Won't fix" })).toMatchObject({
      changes_state_to: "canceled",
      closes_issue: true,
    });
    // A state type works as a name too.
    expect(await facts(updateIssue, { issue: "ENG-41", state: "completed" })).toMatchObject({ closes_issue: true });
    expect(await facts(updateIssue, { issue: "ENG-41", state: "In Review" })).toMatchObject({
      changes_state_to: "started",
      closes_issue: false,
    });
    expect(await facts(updateIssue, { issue: "ENG-41", priority: 3 })).toMatchObject({
      changes_state_to: "",
      closes_issue: false,
    });
  });

  // Negative case: lookup runs before policy, so an agent blocked on SEC must not learn SEC's workflow
  // from the error. "Done" is ENG's name; SEC has none.
  it("refuses a state the team does not have, without naming the team's states", async () => {
    const { facts } = setup();
    const error = await facts(updateIssue, { issue: "SEC-12", state: "Done" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LinearApiError);
    expect(error).toMatchObject({ status: 400, message: "Unknown state for this team" });
    for (const name of ["Triage", "Investigating", "Resolved", "Won't fix", "SEC"]) {
      expect((error as Error).message).not.toContain(name);
    }
  });

  it("is_assigned_to_user reads the issue's current assignee", async () => {
    const { facts } = setup();
    expect(await facts(getIssue, { issue: "ENG-41" })).toMatchObject({ is_assigned_to_user: true });
    expect(await facts(getIssue, { issue: "ENG-42" })).toMatchObject({ is_assigned_to_user: false });
    expect(await facts(getIssue, { issue: "SEC-14" })).toMatchObject({ is_assigned_to_user: false });
    // Assigning it to yourself in the same call does not make it yours for policy.
    expect(await facts(updateIssue, { issue: "ENG-42", assignee: "me" })).toMatchObject({
      is_assigned_to_user: false,
      assigns_external_user: false,
    });
  });

  it("issue_is_confidential: a private team, a confidential label, or a confidential label group", async () => {
    const { facts } = setup();
    // SEC is private.
    expect(await facts(getIssue, { issue: "SEC-14" })).toMatchObject({ issue_is_confidential: true });
    // ENG is not, but ENG-43 has the Security label.
    expect(await facts(getIssue, { issue: "ENG-43" })).toMatchObject({ issue_is_confidential: true });
    expect(await facts(getIssue, { issue: "ENG-41" })).toMatchObject({ issue_is_confidential: false });
    // Adding the label in an update makes it confidential; removing it does not make it ordinary.
    expect(await facts(updateIssue, { issue: "ENG-41", labels: ["security"] })).toMatchObject({
      issue_is_confidential: true,
    });
    expect(await facts(updateIssue, { issue: "ENG-43", labels: ["Bug"] })).toMatchObject({
      issue_is_confidential: true,
    });
    expect(hasConfidentialLabel(["Incident"])).toBe(true);
    expect(hasConfidentialLabel(["Bug", "Frontend"])).toBe(false);
  });

  it("project_id is empty for an issue without a project", async () => {
    const { facts } = setup();
    expect(await facts(commentIssue, { issue: "ENG-42", body: "hi" })).toEqual({
      team_key: "ENG",
      project_id: "",
      is_assigned_to_user: false,
      issue_is_confidential: false,
    });
  });

  it("sets_urgent_priority only for priority 1", async () => {
    const { facts } = setup();
    expect(await facts(updateIssue, { issue: "ENG-41", priority: 1 })).toMatchObject({ sets_urgent_priority: true });
    expect(await facts(updateIssue, { issue: "ENG-41", priority: 0 })).toMatchObject({ sets_urgent_priority: false });
    expect(await facts(createIssue, { team: "ENG", title: "x", priority: 1 })).toMatchObject({
      sets_urgent_priority: true,
    });
  });

  it("assigns_external_user: a guest, or a member outside the verified domains", async () => {
    const { facts } = setup();
    expect(await facts(updateIssue, { issue: "SEC-12", assignee: LINEAR_DEMO_OUTSIDE_USER })).toMatchObject({
      assigns_external_user: true,
    });
    expect(await facts(updateIssue, { issue: "SEC-12", assignee: "DAN@ACME.COM" })).toMatchObject({
      assigns_external_user: false,
    });
    expect(await facts(updateIssue, { issue: "SEC-12", assignee: null })).toMatchObject({
      assigns_external_user: false,
    });
    // With no verified domains everyone but the connected user is outside.
    const unverified = setup([]);
    expect(await unverified.facts(updateIssue, { issue: "SEC-12", assignee: "dan@acme.com" })).toMatchObject({
      assigns_external_user: true,
    });
    expect(await unverified.facts(updateIssue, { issue: "SEC-12", assignee: "me" })).toMatchObject({
      assigns_external_user: false,
    });
  });

  // Negative case: whether an email is a workspace member must not be learnable before policy. An
  // unknown assignee does not fail lookup; it counts as external, and only execute refuses it.
  it("an assignee who is not in the workspace counts as external, and only execute refuses it", async () => {
    const { client, facts } = setup();
    expect(await facts(updateIssue, { issue: "ENG-41", assignee: "eve@evil.example" })).toMatchObject({
      assigns_external_user: true,
    });
    expect(await facts(createIssue, { team: "ENG", title: "x", assignee: "eve@evil.example" })).toMatchObject({
      is_assigned_to_user: false,
      assigns_external_user: true,
    });
    const error = await runAction(
      updateIssue,
      { client, tenantVerifiedDomains: LINEAR_DEMO_TENANT_DOMAINS },
      {
        issue: "ENG-41",
        assignee: "eve@evil.example",
      },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 404, message: "Unknown assignee" });
    expect(client.writes).toEqual([]);
  });

  it("archive_issue says whether the issue is still open", async () => {
    const { facts } = setup();
    expect(await facts(archiveIssue, { issue: "SEC-12" })).toEqual({
      team_key: "SEC",
      project_id: LINEAR_DEMO_IDS.hardeningProject,
      is_assigned_to_user: false,
      issue_is_confidential: true,
      issue_is_open: true,
    });
    expect(await facts(archiveIssue, { issue: "SEC-11" })).toMatchObject({ issue_is_open: false });
  });

  it("follows an issue that moved teams: its new identifier gives the new team", async () => {
    const { client, facts } = setup();
    const moved = client.moveIssue("ENG-43", "SEC");
    expect(moved).toBe("SEC-15");
    expect(await facts(getIssue, { issue: moved })).toMatchObject({ team_key: "SEC", issue_is_confidential: true });
    await expect(facts(getIssue, { issue: "ENG-43" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("assigns_external_user on the member's own email", () => {
  // The email Linear holds for the member decides, never how the agent spelled it.
  function withMember(email: string, guest = false) {
    const seed = demoLinear();
    seed.users.push({ id: "05e50000-0000-4000-8000-0000000000ff", name: "New", email, guest });
    const client = new FakeLinearClient(seed);
    return (assignee: string) =>
      deriveFacts(updateIssue, updateIssue.args.parse({ issue: "ENG-41", assignee }), {
        client,
        tenantVerifiedDomains: LINEAR_DEMO_TENANT_DOMAINS,
      });
  }

  it.each([
    ["a tenant member in upper case", "Ops@ACME.COM", false],
    ["a tenant member with a +tag", "ops+linear@acme.com", false],
    ["a member at a subdomain of the tenant", "ops@eng.acme.com", true],
    ["a look-alike of the tenant", "ops@acme.com.evil.example", true],
    ["a look-alike with the tenant as a prefix", "ops@acme.co", true],
  ])("%s (%s) -> %s", async (_name, email, external) => {
    expect(await withMember(email)(email.toLowerCase())).toMatchObject({ assigns_external_user: external });
  });

  it("a guest at the tenant's own domain is still outside", async () => {
    expect(await withMember("contractor@acme.com", true)("contractor@acme.com")).toMatchObject({
      assigns_external_user: true,
    });
  });

  it("a member Linear answers with an email that does not parse is outside", async () => {
    const real = new FakeLinearClient(demoLinear());
    const client: LinearClient = Object.assign(Object.create(real) as FakeLinearClient, {
      findUserByEmail: async (email: string) => ({ ...(await real.findUserByEmail(email))!, email: "" }),
    });
    const facts = await deriveFacts(
      updateIssue,
      updateIssue.args.parse({ issue: "ENG-41", assignee: "dan@acme.com" }),
      {
        client,
        tenantVerifiedDomains: LINEAR_DEMO_TENANT_DOMAINS,
      },
    );
    expect(facts).toMatchObject({ assigns_external_user: true });
  });
});

describe("create_issue facts", () => {
  it("reads the team from Linear, whatever case the agent used", async () => {
    const { facts } = setup();
    expect(await facts(createIssue, { team: "sec", title: "x" })).toEqual({
      team_key: "SEC",
      project_id: "",
      is_assigned_to_user: false,
      issue_is_confidential: true,
      sets_urgent_priority: false,
      assigns_external_user: false,
    });
    expect(await facts(createIssue, { team: LINEAR_DEMO_IDS.engTeam, title: "x" })).toMatchObject({
      team_key: "ENG",
      issue_is_confidential: false,
    });
  });

  it("covers the assignee, labels and project", async () => {
    const { facts } = setup();
    expect(
      await facts(createIssue, {
        team: "ENG",
        title: "x",
        assignee: LINEAR_DEMO_VIEWER_EMAIL,
        labels: ["SECURITY"],
        project: LINEAR_DEMO_IDS.dashboardProject,
      }),
    ).toMatchObject({
      is_assigned_to_user: true,
      issue_is_confidential: true,
      project_id: LINEAR_DEMO_IDS.dashboardProject,
      assigns_external_user: false,
    });
    expect(await facts(createIssue, { team: "ENG", title: "x", assignee: LINEAR_DEMO_OUTSIDE_USER })).toMatchObject({
      is_assigned_to_user: false,
      assigns_external_user: true,
    });
  });

  it("refuses an unknown team or project before policy runs, with a generic message", async () => {
    const { facts } = setup();
    await expect(facts(createIssue, { team: "OPS", title: "x" })).rejects.toMatchObject({
      status: 404,
      message: expect.not.stringContaining("OPS"),
    });
    await expect(
      facts(createIssue, { team: "ENG", title: "x", project: "9a0c0000-0000-4000-8000-000000000099" }),
    ).rejects.toMatchObject({ status: 404, message: expect.not.stringContaining("9a0c") });
  });

  it("an unknown label does not fail lookup, still counts if confidential by name, and execute refuses it", async () => {
    const { client, facts } = setup();
    // "Pen test" is SEC's label, not ENG's.
    expect(await facts(createIssue, { team: "ENG", title: "x", labels: ["Pen test"] })).toMatchObject({
      issue_is_confidential: false,
    });
    expect(await facts(updateIssue, { issue: "ENG-41", labels: ["Confidential"] })).toMatchObject({
      issue_is_confidential: true,
    });
    await expect(
      runAction(createIssue, { client, tenantVerifiedDomains: [] }, { team: "ENG", title: "x", labels: ["Pen test"] }),
    ).rejects.toMatchObject({ status: 400, message: "Unknown label for this team" });
    expect(client.writes).toEqual([]);
  });
});

describe("search_issues facts", () => {
  it("team_key is the searched team, or empty for every team", async () => {
    const { facts } = setup();
    expect(await facts(searchIssues, { team: "sec" })).toEqual({ team_key: "SEC", searches_all_teams: false });
    expect(await facts(searchIssues, {})).toEqual({ team_key: "", searches_all_teams: true });
  });
});

describe("lookup failures", () => {
  it.each([
    ["viewer", { viewer: () => Promise.reject(new LinearApiError(429, "slow", "rate_limited", "RATELIMITED")) }],
    [
      "getIssue",
      { getIssue: () => Promise.reject(new LinearApiError(401, "revoked", "http", "AUTHENTICATION_ERROR")) },
    ],
  ] as const)("a failed %s fails archive_issue before anything is written", async (_method, overrides) => {
    const real = new FakeLinearClient(demoLinear());
    const client: LinearClient = Object.assign(Object.create(real) as FakeLinearClient, overrides);
    await expect(
      runAction(archiveIssue, { client, tenantVerifiedDomains: LINEAR_DEMO_TENANT_DOMAINS }, { issue: "SEC-12" }),
    ).rejects.toBeInstanceOf(LinearApiError);
    expect(real.writes).toEqual([]);
  });
});

describe("derive without lookup", () => {
  it.each(
    [getIssue, commentIssue, updateIssue, archiveIssue, createIssue, searchIssues].map((a) => [a.id, a] as const),
  )("%s fails closed", (_id, action) => {
    const sample: Record<string, unknown> = {
      "linear.search_issues": {},
      "linear.get_issue": { issue: "ENG-1" },
      "linear.comment_issue": { issue: "ENG-1", body: "x" },
      "linear.update_issue": { issue: "ENG-1", priority: 1 },
      "linear.archive_issue": { issue: "ENG-1" },
      "linear.create_issue": { team: "ENG", title: "x" },
    };
    const args = (action as AnyActionDefinition).args.parse(sample[action.id]);
    expect(() => (action as AnyActionDefinition).derive(args, { tenantVerifiedDomains: [] })).toThrow(/looked up/);
    expect(() =>
      (action as AnyActionDefinition).derive(args, { tenantVerifiedDomains: [], upstream: { viewerId: "x" } }),
    ).toThrow(/looked up/);
  });
});

describe("resolveState", () => {
  it("prefers an exact name over a type", async () => {
    const team = await new FakeLinearClient().getTeam("ENG");
    // ENG has two started states; the type picks the first in workflow order.
    expect(resolveState(team, "started").name).toBe("In Progress");
    expect(resolveState(team, "  in review ").name).toBe("In Review");
    expect(() => resolveState(team, "Shipped")).toThrow(/^Unknown state for this team$/);
  });
});
