// The GitHub condition presets: "Only these repos", "Ask before targeting the default branch" and
// "Ask before changing workflow files". A preset's label says what the row it adds does: "Ask
// before ..." for an ASK row, and wording that refuses ("Only", "Never", "Block") only for a BLOCK
// row (presets.test.ts checks every preset). Each one is an ordinary grid condition row on a fact the gateway derives from GitHub itself
// (see actions.ts), so an agent cannot get around it by misspelling the repository or leaving the
// branch out.
import type { ConditionPreset } from "../types.js";

// derived.repo is GitHub's own owner/name for the repository, lowercased, so `not_in` compares whole
// names: "acme/web-evil" is not "acme/web". The admin's entries are put in the same form.
export const ONLY_REPOS_PRESET: ConditionPreset = {
  id: "only_repos",
  label: "Only these repos",
  description: "Refuses any other repository. You can change the condition to Ask once it is added.",
  field: "derived.repo",
  operator: "not_in",
  effect: "BLOCK",
  entryLabel: "Repositories (owner/name)",
  sentences: {
    BLOCK: "Can only use {values}",
    ASK: "Will ask you before using a repository other than {values}",
    ALLOW: "Won't ask before using a repository other than {values}",
  },
};

// "Will ask you before committing to a default branch", for each way an action can target one.
function sentencesFor(doing: string): ConditionPreset["sentences"] {
  return {
    ASK: `Will ask you before ${doing}`,
    BLOCK: `Blocked from ${doing}`,
    ALLOW: `Won't ask before ${doing}`,
  };
}

// An omitted branch counts as the default branch, and the default is GitHub's, not the agent's word.
export function defaultBranchPreset(doing: string): ConditionPreset {
  return {
    id: "never_default_branch",
    label: "Ask before targeting the default branch",
    description:
      "Holds a call that targets the repository's default branch, including one that leaves the branch out, until someone approves it.",
    field: "derived.is_default_branch",
    operator: "equals",
    value: true,
    effect: "ASK",
    sentences: sentencesFor(doing),
  };
}

// Any path under .github/workflows/, in any case.
export const WORKFLOW_FILES_PRESET: ConditionPreset = {
  id: "never_workflow_files",
  label: "Ask before changing workflow files",
  description: "Holds a commit that changes a GitHub Actions workflow (.github/workflows/) until someone approves it.",
  field: "derived.touches_workflows",
  operator: "equals",
  value: true,
  effect: "ASK",
  sentences: sentencesFor("changing a GitHub Actions workflow"),
};
