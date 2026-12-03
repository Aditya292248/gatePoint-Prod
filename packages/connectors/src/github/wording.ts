// How the dashboard words GitHub's branch writes for a reviewer: where the commit or pull request
// lands, as policy decided it (the recorded target), with an omitted branch read as the default.
import type { ActionTarget, ActionWording, DerivedFacts } from "../types.js";
import { displayText, quotedText } from "../wording.js";

// "acme/web on branch main", or "acme/web on the default branch" for a row without a target.
function branchWhere(args: Readonly<Record<string, unknown>>, branchArg: string, target: ActionTarget | null): string {
  const repo = displayText(target?.repo ?? args.repo);
  const branch = target?.branch ?? args[branchArg];
  return `${repo} on ${branch === undefined ? "the default branch" : `branch ${displayText(branch)}`}`;
}

// The rule preview's "acme/web on main" (the default branch), from the facts GitHub itself gave.
function factsWhere(derived: DerivedFacts): string {
  const repo = typeof derived.repo === "string" ? displayText(derived.repo, 60) : "a repository";
  if (typeof derived.target_branch !== "string") return repo;
  const branch = displayText(derived.target_branch, 60);
  return `${repo} on ${derived.is_default_branch === true ? `${branch} (the default branch)` : branch}`;
}

function workflowNote(derived: DerivedFacts): string {
  return derived.touches_workflows === true ? " · changes a GitHub Actions workflow" : "";
}

// The repository a call names, as GitHub resolved it, for actions without a branch.
const repoPreview = (doing: string) => (derived: DerivedFacts) => `${doing} in ${factsWhere(derived)}`;

export const GITHUB_WORDING = {
  // A commit shows the file path and where it lands: the repository and the branch policy decided on
  // (ctx.target, so an omitted branch reads as the default branch it resolved to). Never the content.
  commitFile: {
    summary: (args, target) => `Commit ${quotedText(args.path)} to ${branchWhere(args, "branch", target)}`,
    preview: (derived) => `Commit to ${factsWhere(derived)}${workflowNote(derived)}`,
  },
  createPullRequest: {
    summary: (args, target) =>
      `Open pull request ${quotedText(args.title)} from ${displayText(args.head)} into ${branchWhere(args, "base", target)}`,
    preview: (derived) => `Open a pull request into ${factsWhere(derived)}`,
  },
  deleteBranch: {
    summary: (args, target) => `Delete ${branchWhere(args, "branch", target)}`,
    preview: (derived) => `Delete ${factsWhere(derived)}`,
  },
  createIssue: {
    summary: (args) => `Open issue ${quotedText(args.title)} in ${displayText(args.repo)}`,
    preview: repoPreview("Open an issue"),
  },
  commentIssue: {
    summary: (args) => `Comment on issue #${displayText(args.issueNumber)} in ${displayText(args.repo)}`,
    preview: repoPreview("Comment on an issue"),
  },
  getFile: {
    summary: (args) => `Read ${quotedText(args.path)} in ${displayText(args.repo)}`,
    preview: repoPreview("Read a file"),
  },
} satisfies Record<string, ActionWording>;
