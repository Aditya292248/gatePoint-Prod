// How the dashboard words GitHub's branch writes for a reviewer: where the commit or pull request
// lands, as policy decided it (the recorded target), with an omitted branch read as the default.
import type { ActionTarget, ActionWording } from "../types.js";
import { displayText, quotedText } from "../wording.js";

// "acme/web on branch main", or "acme/web on the default branch" for a row without a target.
function branchWhere(args: Readonly<Record<string, unknown>>, branchArg: string, target: ActionTarget | null): string {
  const repo = displayText(target?.repo ?? args.repo);
  const branch = target?.branch ?? args[branchArg];
  return `${repo} on ${branch === undefined ? "the default branch" : `branch ${displayText(branch)}`}`;
}

export const GITHUB_WORDING = {
  commitFile: {
    summary: (args, target) => `Commit ${quotedText(args.path)} to ${branchWhere(args, "branch", target)}`,
  },
  createPullRequest: {
    summary: (args, target) =>
      `Open pull request ${quotedText(args.title)} from ${displayText(args.head)} into ${branchWhere(args, "base", target)}`,
  },
} satisfies Record<string, ActionWording>;
