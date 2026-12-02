// The GitHub condition presets: "Only these repos", "Never the default branch" and "Never workflow
// files". Each one is an ordinary grid condition row on a fact the gateway derives from GitHub itself
// (see actions.ts), so an agent cannot get around it by misspelling the repository or leaving the
// branch out.
import type { ConditionPreset } from "../types.js";

// derived.repo is GitHub's own owner/name for the repository, lowercased, so `not_in` compares whole
// names: "acme/web-evil" is not "acme/web". The admin's entries are put in the same form.
export const ONLY_REPOS_PRESET: ConditionPreset = {
  id: "only_repos",
  label: "Only these repos",
  description: "Any other repository is refused (or needs your approval, if you choose Ask).",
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
    label: "Never the default branch",
    description: "Holds a call that targets the repository's default branch, including one that leaves the branch out.",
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
  label: "Never workflow files",
  description: "Holds a commit that changes a GitHub Actions workflow (.github/workflows/).",
  field: "derived.touches_workflows",
  operator: "equals",
  value: true,
  effect: "ASK",
  sentences: sentencesFor("changing a GitHub Actions workflow"),
};
