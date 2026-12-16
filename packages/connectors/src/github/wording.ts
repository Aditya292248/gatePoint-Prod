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

// "Close #41", "Reopen #41" or "Update #41", by the state the call sets. The number may be an issue or a
// pull request, so the sentence does not say which.
function issueChange(args: Readonly<Record<string, unknown>>): string {
  const verb = args.state === "closed" ? "Close" : args.state === "open" ? "Reopen" : "Update";
  return `${verb} issue or pull request #${displayText(args.issueNumber)}`;
}

const MERGE_METHODS: Readonly<Record<string, string>> = {
  merge: "with a merge commit",
  squash: "by squashing",
  rebase: "by rebasing",
};

const REVIEW_VERBS: Readonly<Record<string, string>> = {
  APPROVE: "Approve",
  REQUEST_CHANGES: "Request changes on",
  COMMENT: "Review",
};

// A merge's base branch is GitHub's, read when policy decided (the recorded target), never an argument.
function mergeWhere(args: Readonly<Record<string, unknown>>, target: ActionTarget | null): string {
  const repo = displayText(target?.repo ?? args.repo);
  return target?.branch === undefined ? repo : `${repo} on branch ${displayText(target.branch)}`;
}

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
  getIssue: {
    summary: (args) => `Read issue #${displayText(args.issueNumber)} in ${displayText(args.repo)}`,
    preview: repoPreview("Read an issue"),
  },
  updateIssue: {
    summary: (args) => `${issueChange(args)} in ${displayText(args.repo)}`,
    preview: (derived) =>
      `Update an issue in ${factsWhere(derived)}${derived.closes_issue === true ? " · closes it" : ""}`,
  },
  listPullRequests: {
    summary: (args) => `List pull requests in ${displayText(args.repo)}`,
    preview: repoPreview("List pull requests"),
  },
  getPullRequest: {
    summary: (args) => `Read pull request #${displayText(args.pullNumber)} in ${displayText(args.repo)}`,
    preview: repoPreview("Read a pull request"),
  },
  reviewPullRequest: {
    summary: (args) =>
      `${REVIEW_VERBS[String(args.event)] ?? "Review"} pull request #${displayText(args.pullNumber)} in ${displayText(args.repo)}`,
    preview: (derived) =>
      `Review a pull request in ${factsWhere(derived)}${derived.approves === true ? " · approves it" : ""}`,
  },
  mergePullRequest: {
    // The method, and whether the agent wrote the commit message, but never the message itself.
    summary: (args, target) =>
      `Merge pull request #${displayText(args.pullNumber)} into ${mergeWhere(args, target)} ` +
      (MERGE_METHODS[String(args.mergeMethod)] ?? MERGE_METHODS.merge) +
      (args.commitTitle !== undefined || args.commitMessage !== undefined ? ", with a commit message it wrote" : ""),
    preview: (derived) => `Merge a pull request into ${factsWhere(derived)}`,
  },
  listBranches: {
    summary: (args) => `List branches in ${displayText(args.repo)}`,
    preview: repoPreview("List branches"),
  },
  createBranch: {
    summary: (args) =>
      `Create branch ${displayText(args.branch)} in ${displayText(args.repo)}` +
      (args.from === undefined ? "" : ` from ${displayText(args.from)}`),
    preview: repoPreview("Create a branch"),
  },
  listCommits: {
    summary: (args) => `List commits in ${displayText(args.repo)}`,
    preview: repoPreview("List commits"),
  },
  searchCode: {
    summary: (args) =>
      args.repo === undefined ? "Search code in every repository" : `Search code in ${displayText(args.repo)}`,
    preview: (derived) =>
      typeof derived.repo === "string" && derived.repo !== ""
        ? `Search code in ${displayText(derived.repo, 60)}`
        : "Search code in every repository",
  },
} satisfies Record<string, ActionWording>;
