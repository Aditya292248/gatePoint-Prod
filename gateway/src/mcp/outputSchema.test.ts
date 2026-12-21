// The tools' output schemas, without a database: every action has one, the results the fake Gmail
// and GitHub executors return validate against it (with the SDK's own Ajv validator), and the full set is
// snapshotted so an accidental schema change shows up in review.
//
// Negative case: Gatepoint status objects validate, but a status object with an unknown status, or
// a result missing a required field, does not.
import {
  DEMO_EXFILTRATION_ADDRESS,
  DEMO_INJECTION_MESSAGE_ID,
  FakeGitHubExecutor,
  FakeGmailExecutor,
  GITHUB_DEMO_DEPS_PULL,
  GITHUB_DEMO_FEATURE_BRANCH,
  GITHUB_DEMO_INJECTION_ISSUE,
  GITHUB_DEMO_REPO,
  GITHUB_DEMO_RELEASE_BRANCH,
  mcpToolName,
} from "@gatepoint/connectors";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { describe, expect, it } from "vitest";

import { connectorRegistry } from "../pipeline/connectors";
import { toolOutputSchema } from "./outputSchema";

const ACTIONS = connectorRegistry.actions;
const validator = new AjvJsonSchemaValidator();
const validate = (actionId: string, value: unknown) =>
  validator.getValidator(toolOutputSchema(ACTIONS.find((action) => action.id === actionId)!))(value);

const actionIdsOf = (connectorId: string) =>
  ACTIONS.filter((action) => action.connectorId === connectorId)
    .map((action) => action.id)
    .sort();

describe("toolOutputSchema", () => {
  it("is an object schema for every action", () => {
    for (const action of ACTIONS) {
      expect(toolOutputSchema(action).type, action.id).toBe("object");
    }
  });

  it("matches the snapshot", () => {
    const schemas = Object.fromEntries(ACTIONS.map((action) => [mcpToolName(action), toolOutputSchema(action)]));
    expect(schemas).toMatchSnapshot();
  });

  it("accepts what each Gmail action returns from the fake executor", async () => {
    const gmail = FakeGmailExecutor.demo();
    const calls: [string, Record<string, unknown>][] = [
      ["gmail.search_messages", { query: "invoice" }],
      ["gmail.get_message", { messageId: DEMO_INJECTION_MESSAGE_ID }],
      ["gmail.create_draft", { to: ["dan@acme.com"], subject: "Hello", body: "Hi Dan" }],
      ["gmail.forward", { messageId: DEMO_INJECTION_MESSAGE_ID, to: [DEMO_EXFILTRATION_ADDRESS] }],
    ];
    expect(calls.map(([id]) => id).sort()).toEqual(actionIdsOf("gmail"));

    for (const [actionId, args] of calls) {
      const { result } = await gmail.run(actionId, args);
      expect(validate(actionId, result), actionId).toMatchObject({ valid: true });
    }
  });

  it("accepts what each GitHub action returns from the fake executor", async () => {
    const github = FakeGitHubExecutor.demo();
    const repo = GITHUB_DEMO_REPO;
    const calls: [string, Record<string, unknown>][] = [
      ["github.list_repos", {}],
      ["github.get_file", { repo, path: "package.json" }],
      ["github.search_issues", { repo, query: "deploy" }],
      ["github.create_issue", { repo, title: "Flaky test" }],
      ["github.comment_issue", { repo, issueNumber: GITHUB_DEMO_INJECTION_ISSUE, body: "Looking into it" }],
      ["github.create_pull_request", { repo, title: "Node 22", head: GITHUB_DEMO_FEATURE_BRANCH }],
      [
        "github.commit_file",
        { repo, path: "NOTES.md", content: "Notes\n", message: "Add notes", branch: GITHUB_DEMO_FEATURE_BRANCH },
      ],
      ["github.delete_branch", { repo, branch: GITHUB_DEMO_RELEASE_BRANCH }],
      ["github.get_issue", { repo, issueNumber: GITHUB_DEMO_INJECTION_ISSUE }],
      ["github.list_pull_requests", { repo, state: "all" }],
      ["github.get_pull_request", { repo, pullNumber: GITHUB_DEMO_DEPS_PULL }],
      ["github.list_branches", { repo }],
      ["github.list_commits", { repo }],
      ["github.search_code", { query: "mountDashboard" }],
      ["github.update_issue", { repo, issueNumber: 41, state: "closed", stateReason: "completed" }],
      ["github.review_pull_request", { repo, pullNumber: GITHUB_DEMO_DEPS_PULL, event: "APPROVE" }],
      ["github.create_branch", { repo, branch: "docs/typo" }],
      ["github.merge_pull_request", { repo, pullNumber: GITHUB_DEMO_DEPS_PULL }],
    ];
    expect(calls.map(([id]) => id).sort()).toEqual(actionIdsOf("github"));

    for (const [actionId, args] of calls) {
      const { result } = await github.run(actionId, args);
      expect(validate(actionId, result), actionId).toMatchObject({ valid: true });
    }
  });

  it("accepts Gatepoint's status objects", () => {
    for (const value of [
      { status: "denied", reason: "Blocked by a rule", tool_call_id: "tc_1" },
      { status: "approval_pending", approval_id: "ap_1", tool_call_id: "tc_1", message: "Waiting" },
      { status: "approved_running", approval_id: "ap_1", tool_call_id: "tc_1", message: "Running" },
      { status: "failed", code: "upstream_timeout", tool_call_id: "tc_1" },
      { status: "connection_required", connectorId: "gmail", reason: "missing_scopes", missingScopes: ["x"] },
    ]) {
      expect(validate("gmail.forward", value), value.status).toMatchObject({ valid: true });
    }
  });

  it("rejects an unknown status and a result missing a field", () => {
    expect(validate("gmail.forward", { status: "maybe" })).toMatchObject({ valid: false });
    expect(validate("gmail.forward", { id: "m1", threadId: "t1", attachmentCount: 0 })).toMatchObject({
      valid: false,
    });
  });
});
