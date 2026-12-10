// How the dashboard words Jira's actions: the reviewer's sentence for a held call, its warnings, and the
// rule preview's line. Descriptions, comment bodies and JQL text beyond a short quote are never put into
// any of them.
import type { ActionTarget, ActionWording, ApprovalFlag, DerivedFacts } from "../types.js";
import { displayText, quotedText } from "../wording.js";

const text = (value: unknown, max = 40) => displayText(value, max);

// The issue by the key Jira resolved it to (the recorded target), else as the agent wrote it.
const issueRef = (args: Readonly<Record<string, unknown>>, target: ActionTarget | null) =>
  text(target?.issue ?? args.issue, 30);

// "in ENG · bug · assigns someone outside your organization": facts only, never issue text.
function factsLine(doing: string, derived: DerivedFacts): string {
  const parts = [doing];
  if (typeof derived.project_key === "string" && derived.project_key)
    parts[0] += ` in ${text(derived.project_key, 20)}`;
  if (typeof derived.issue_type === "string" && derived.issue_type) parts.push(text(derived.issue_type, 30));
  if (derived.assigns_external_user === true) parts.push("assigns someone outside your organization");
  if (derived.closes_issue === true) parts.push("closes the issue");
  if (derived.issue_is_done === true) parts.push("already done");
  return parts.join(" · ");
}

function assigneeFlags(derived: DerivedFacts): ApprovalFlag[] {
  return derived.assigns_external_user === true
    ? [{ code: "external_assignee", label: "Assigns an outside person" }]
    : [];
}

const assigneeText = (value: unknown) => (value === "me" ? "you" : value === null ? "nobody" : text(value, 60));

export const JIRA_WORDING = {
  searchIssues: {
    phrase: "search Jira issues",
    noun: "Jira search",
    summary: (args) => {
      const where = typeof args.project === "string" ? ` in ${text(args.project, 20)}` : " in every project";
      return typeof args.jql === "string" && args.jql.trim()
        ? `Search issues${where} matching ${quotedText(args.jql, 60)}`
        : `List recent issues${where}`;
    },
    preview: (derived) =>
      derived.searches_all_projects === true ? "Search issues in every project" : factsLine("Search issues", derived),
  },
  getIssue: {
    phrase: "read a Jira issue",
    noun: "Jira read",
    summary: (args, target) => `Read issue ${issueRef(args, target)}`,
    preview: (derived) => factsLine("Read an issue", derived),
  },
  createIssue: {
    phrase: "create a Jira issue",
    noun: "Jira create",
    quotedArg: "summary",
    summary: (args) =>
      `Create ${text(args.issueType ?? "Task", 30)} ${quotedText(args.summary)} in ${text(args.project, 20)}` +
      (args.assignee !== undefined ? `, assigned to ${assigneeText(args.assignee)}` : ""),
    preview: (derived) => factsLine("Create an issue", derived),
    flags: assigneeFlags,
  },
  commentIssue: {
    phrase: "comment on a Jira issue",
    noun: "Jira comment",
    summary: (args, target) => `Comment on issue ${issueRef(args, target)}`,
    preview: (derived) => factsLine("Comment on an issue", derived),
  },
  transitionIssue: {
    phrase: "change a Jira issue's status",
    noun: "Jira status change",
    summary: (args, target) => `Move issue ${issueRef(args, target)} to ${quotedText(args.status, 40)}`,
    preview: (derived) => factsLine("Change an issue's status", derived),
    flags: (derived) => (derived.closes_issue === true ? [{ code: "closes_issue", label: "Closes the issue" }] : []),
  },
  assignIssue: {
    phrase: "assign a Jira issue",
    noun: "Jira assign",
    summary: (args, target) =>
      args.assignee === null
        ? `Unassign issue ${issueRef(args, target)}`
        : `Assign issue ${issueRef(args, target)} to ${assigneeText(args.assignee)}`,
    preview: (derived) => factsLine(derived.unassigns === true ? "Unassign an issue" : "Assign an issue", derived),
    flags: assigneeFlags,
  },
  deleteIssue: {
    phrase: "delete a Jira issue",
    noun: "Jira delete",
    summary: (args, target) =>
      `Permanently delete issue ${issueRef(args, target)}${args.deleteSubtasks === true ? " and its sub-tasks" : ""}`,
    preview: (derived) => factsLine("Delete an issue", derived),
    flags: () => [{ code: "permanent_delete", label: "Cannot be undone" }],
  },
} satisfies Record<string, ActionWording>;
