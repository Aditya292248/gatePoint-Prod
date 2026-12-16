// The GitHub condition presets: each builds a valid grid row from the admin's input, refuses input it
// cannot use, and reads back as a plain sentence. Negative cases: a repository typed in another case or
// with a trailing slash is put in canonical form (so the row still matches GitHub's name), and a
// lookalike name never counts as one of the listed repositories.
import { evaluatePolicies, toLoadedPolicies, type GridCondition } from "@gatepoint/policy";
import { describe, expect, it } from "vitest";

import {
  conditionFields,
  presetCondition,
  presetFor,
  PresetInputError,
  presetSentence,
  presetSentences,
} from "../types.js";
import {
  commitFile,
  createPullRequest,
  deleteBranch,
  getFile,
  listRepos,
  mergePullRequest,
  reviewPullRequest,
  searchCode,
  searchIssues,
  updateIssue,
} from "./actions.js";
import { githubConnector } from "./manifest.js";
import { gmailConnector } from "../gmail/manifest.js";

describe("which actions offer which presets", () => {
  it("offers each preset only where its fact exists", () => {
    const offered = Object.fromEntries(
      githubConnector.actions.map((action) => [action.id, (action.presets ?? []).map((preset) => preset.id)]),
    );
    expect(offered).toEqual({
      "github.list_repos": [],
      "github.get_file": ["only_repos"],
      "github.search_issues": [],
      "github.create_issue": ["only_repos"],
      "github.comment_issue": ["only_repos"],
      "github.create_pull_request": ["only_repos", "never_default_branch"],
      "github.commit_file": ["only_repos", "never_default_branch", "never_workflow_files"],
      "github.delete_branch": ["only_repos", "never_default_branch"],
      "github.get_issue": ["only_repos"],
      "github.list_pull_requests": ["only_repos"],
      "github.get_pull_request": ["only_repos"],
      "github.list_branches": ["only_repos"],
      "github.list_commits": ["only_repos"],
      "github.search_code": ["only_repos"],
      "github.update_issue": ["only_repos", "ask_close_issue"],
      "github.review_pull_request": ["only_repos", "ask_approve_pull"],
      "github.create_branch": ["only_repos"],
      "github.merge_pull_request": ["only_repos", "never_default_branch"],
    });
    // list_repos and search_issues name no single repository, so "only these repos" cannot apply.
    expect(listRepos.presets).toBeUndefined();
    expect(searchIssues.presets).toBeUndefined();
    // search_code's repo fact is "" for a search of every repository, which the preset's row refuses.
    const onlyWeb = presetCondition(searchCode, "only_repos", { values: ["acme/web"] });
    expect(decide(onlyWeb, { repo: "acme/web" })).toBe("allow");
    expect(decide(onlyWeb, { repo: "" })).toBe("deny");
    expect(decide(onlyWeb, { repo: "acme/docs" })).toBe("deny");
  });

  it("marks the repository fact as canonical owner/name", () => {
    expect(conditionFields(getFile).find((field) => field.field === "derived.repo")).toMatchObject({
      kind: "text",
      format: "repository",
    });
  });
});

describe("Only these repos", () => {
  it("compiles to a not_in Block row of canonical names", () => {
    expect(presetCondition(commitFile, "only_repos", { values: ["acme/web", "acme/docs"] })).toEqual({
      field: "derived.repo",
      operator: "not_in",
      value: ["acme/web", "acme/docs"],
      effect: "BLOCK",
    });
  });

  it.each([
    ["different case", "Acme/Web"],
    ["a trailing slash", "acme/web/"],
    ["case and a trailing slash", " ACME/WEB/ "],
    ["a .git suffix", "acme/web.git"],
    ["a GitHub URL", "https://github.com/acme/web"],
  ])("puts %s in canonical form", (_label, typed) => {
    expect(presetCondition(commitFile, "only_repos", { values: [typed] }).value).toEqual(["acme/web"]);
  });

  it("drops duplicates that differ only in spelling", () => {
    expect(presetCondition(commitFile, "only_repos", { values: ["acme/web", "Acme/Web/", "acme/docs"] }).value).toEqual(
      ["acme/web", "acme/docs"],
    );
  });

  it.each([
    ["no entries", []],
    ["only blank entries", ["  "]],
    ["a name without an owner", ["web"]],
    ["a path inside a repository", ["acme/web/src"]],
    ["a wildcard", ["acme/*"]],
  ])("refuses %s", (_label, values) => {
    expect(() => presetCondition(commitFile, "only_repos", { values })).toThrow(PresetInputError);
  });

  it("can ask instead of block", () => {
    expect(presetCondition(getFile, "only_repos", { values: ["acme/web"], effect: "ASK" }).effect).toBe("ASK");
  });

  it.each([
    ["BLOCK", ["acme/web"], "Can only use acme/web"],
    ["BLOCK", ["acme/web", "acme/docs"], "Can only use acme/web or acme/docs"],
    ["BLOCK", ["a/x", "a/y", "a/z"], "Can only use a/x, a/y or a/z"],
    ["ASK", ["acme/web"], "Will ask you before using a repository other than acme/web"],
    ["ALLOW", ["acme/web"], "Won't ask before using a repository other than acme/web"],
  ] as const)("reads as a sentence (%s %j)", (effect, values, sentence) => {
    const condition = presetCondition(commitFile, "only_repos", { values: [...values], effect });
    expect(presetSentence(presetFor(commitFile, condition)!, condition)).toBe(sentence);
  });

  // The row runs on derived.repo, which is GitHub's own name lowercased. Compiled the way the
  // gateway compiles a grid row, it lets the listed repository through and nothing that only looks
  // like it.
  it.each([
    ["the listed repository", "acme/web", "allow"],
    ["a lookalike with a suffix", "acme/web-evil", "deny"],
    ["a lookalike prefix", "acme/we", "deny"],
    ["another owner", "evil/web", "deny"],
  ])("as a policy: %s -> %s", (_label, repo, effect) => {
    const row = presetCondition(commitFile, "only_repos", { values: ["Acme/Web/"] });
    expect(decide(row, { repo })).toBe(effect);
  });
});

describe("Ask before targeting the default branch", () => {
  it("compiles to an Ask row on is_default_branch", () => {
    expect(presetCondition(commitFile, "never_default_branch")).toEqual({
      field: "derived.is_default_branch",
      operator: "equals",
      value: true,
      effect: "ASK",
    });
  });

  it("takes no entries", () => {
    expect(() => presetCondition(commitFile, "never_default_branch", { values: ["main"] })).toThrow(PresetInputError);
  });

  it.each([
    [commitFile, "ASK", "Will ask you before committing to a default branch"],
    [commitFile, "BLOCK", "Blocked from committing to a default branch"],
    [createPullRequest, "ASK", "Will ask you before opening a pull request into a default branch"],
    [deleteBranch, "BLOCK", "Blocked from deleting a default branch"],
  ] as const)("reads as a sentence for %s (%s)", (action, effect, sentence) => {
    const condition = presetCondition(action, "never_default_branch", { effect });
    expect(presetSentence(presetFor(action, condition)!, condition)).toBe(sentence);
  });

  it("as a policy: holds the default branch, lets another branch through", () => {
    const row = presetCondition(commitFile, "never_default_branch");
    expect(decide(row, { is_default_branch: true })).toBe("require_approval");
    expect(decide(row, { is_default_branch: false })).toBe("allow");
  });
});

describe("Ask before closing an issue, Ask before approving a pull request", () => {
  it("compile to Ask rows on the facts the call itself sets", () => {
    expect(presetCondition(updateIssue, "ask_close_issue")).toEqual({
      field: "derived.closes_issue",
      operator: "equals",
      value: true,
      effect: "ASK",
    });
    expect(presetCondition(reviewPullRequest, "ask_approve_pull")).toEqual({
      field: "derived.approves",
      operator: "equals",
      value: true,
      effect: "ASK",
    });
  });

  it("read as sentences", () => {
    const close = presetCondition(updateIssue, "ask_close_issue");
    expect(presetSentence(presetFor(updateIssue, close)!, close)).toBe(
      "Will ask you before closing an issue or pull request",
    );
    const approve = presetCondition(reviewPullRequest, "ask_approve_pull", { effect: "BLOCK" });
    expect(presetSentence(presetFor(reviewPullRequest, approve)!, approve)).toBe(
      "Blocked from approving a pull request",
    );
  });

  it("NEGATIVE: hold closing and approving, but not a label change or a plain comment", () => {
    const close = presetCondition(updateIssue, "ask_close_issue");
    expect(decide(close, { closes_issue: true })).toBe("require_approval");
    expect(decide(close, { closes_issue: false })).toBe("allow");
    const approve = presetCondition(reviewPullRequest, "ask_approve_pull");
    expect(decide(approve, { approves: true })).toBe("require_approval");
    expect(decide(approve, { approves: false })).toBe("allow");
  });

  it("merging offers the default-branch preset with its own sentence", () => {
    const condition = presetCondition(mergePullRequest, "never_default_branch");
    expect(presetSentence(presetFor(mergePullRequest, condition)!, condition)).toBe(
      "Will ask you before merging into a default branch",
    );
  });
});

describe("Ask before changing workflow files", () => {
  it("compiles to an Ask row on touches_workflows", () => {
    expect(presetCondition(commitFile, "never_workflow_files")).toEqual({
      field: "derived.touches_workflows",
      operator: "equals",
      value: true,
      effect: "ASK",
    });
  });

  it("is only offered where a commit can touch a workflow", () => {
    expect(() => presetCondition(deleteBranch, "never_workflow_files")).toThrow(PresetInputError);
  });

  it("reads as a sentence", () => {
    const condition = presetCondition(commitFile, "never_workflow_files");
    expect(presetSentence(presetFor(commitFile, condition)!, condition)).toBe(
      "Will ask you before changing a GitHub Actions workflow",
    );
  });
});

// A preset's label is the button the admin presses, so it must say what the row it adds does. An
// Ask row says "Ask before ...", and refusing words ("Only", "Never", "Block") are kept for a row
// that denies the call. Negative case: a label with "Never" or "Block" never compiles to an Ask row.
describe("preset labels say what the preset does", () => {
  const everyPreset = [...githubConnector.actions, ...gmailConnector.actions].flatMap((action) =>
    (action.presets ?? []).map((preset) => ({ action, preset })),
  );
  const REFUSING = /\b(only|never|block|blocks|blocked|deny|denies|refuse|refuses)\b/i;

  it("has presets to check", () => {
    expect(everyPreset.length).toBeGreaterThan(0);
  });

  it.each(everyPreset.map(({ action, preset }) => [action.id, preset.label, action, preset] as const))(
    "%s: “%s” compiles to the effect its label names",
    (_id, label, action, preset) => {
      const row = presetCondition(action, preset.id, preset.value === undefined ? { values: ["acme/web"] } : {});
      // The facts that make the row match.
      const derived = {
        [row.field.replace(/^derived\./, "")]: preset.value === undefined ? "acme/docs" : preset.value,
      };
      const decision = decide(row, derived);
      if (/^Ask before /.test(label)) {
        expect(row.effect).toBe("ASK");
        expect(decision).toBe("require_approval");
        expect(label).not.toMatch(REFUSING);
      } else {
        // Anything else must be a refusal, and must say so.
        expect(label).toMatch(REFUSING);
        expect(row.effect).toBe("BLOCK");
        expect(decision).toBe("deny");
      }
    },
  );

  it("never pairs refusing words with an Ask row", () => {
    for (const { action, preset } of everyPreset) {
      const row = presetCondition(action, preset.id, preset.value === undefined ? { values: ["acme/web"] } : {});
      if (REFUSING.test(preset.label)) expect(row.effect, `${action.id} ${preset.label}`).not.toBe("ASK");
      if (row.effect === "ASK") expect(preset.label, action.id).toMatch(/^Ask before /);
    }
  });
});

describe("presetSentences", () => {
  it("reads only the rows that are presets, once each", () => {
    const rows: GridCondition[] = [
      presetCondition(commitFile, "only_repos", { values: ["acme/web"] }),
      presetCondition(commitFile, "never_default_branch"),
      presetCondition(commitFile, "never_default_branch"),
      // Not a preset: the false side of the fact.
      { field: "derived.is_default_branch", operator: "equals", value: false, effect: "ASK" },
      { field: "args.message", operator: "contains", value: "wip", effect: "BLOCK" },
    ];
    expect(presetSentences(commitFile, rows)).toEqual([
      "Can only use acme/web",
      "Will ask you before committing to a default branch",
    ]);
  });
});

// One grid row compiled as the gateway's compileGridCell compiles it (default allow, the row as a
// request rule), then evaluated by the engine.
function decide(row: GridCondition, derived: Record<string, unknown>) {
  const effects = { ALLOW: "allow", ASK: "require_approval", BLOCK: "deny" } as const;
  const match = Array.isArray(row.value)
    ? { jsonpath: `$.${row.field}`, operator: row.operator, values: row.value }
    : { jsonpath: `$.${row.field}`, operator: row.operator, value: row.value };
  const policyJson = {
    policy_id: "grid:*:github.commit_file",
    schema_version: "2024-05-01",
    name: "grid",
    scope: { tenant_id: "tenant-1", tool_id: "github.commit_file" },
    default_effect: "allow",
    rules: [{ id: "condition-1", phase: "request", match: [match], effect: effects[row.effect] }],
  };
  const policies = toLoadedPolicies([
    {
      id: "p",
      tenantId: "tenant-1",
      agentId: null,
      toolId: "github.commit_file",
      version: 1,
      policyIdentifier: "p",
      name: "p",
      policyJson,
    },
  ]);
  return evaluatePolicies(policies, {
    tenantId: "tenant-1",
    agentId: "agent-1",
    toolId: "github.commit_file",
    phase: "request",
    payload: { derived },
  }).decision.effect;
}
