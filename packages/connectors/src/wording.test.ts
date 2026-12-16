// What reviewers read for the connectors' risky calls, and the time drift a re-check accepts.
import { describe, expect, it } from "vitest";

import { calendarConnector } from "./calendar/manifest.js";
import { githubConnector } from "./github/manifest.js";
import { gmailConnector } from "./gmail/manifest.js";
import { factDriftExplained, findAction, type ConnectorManifest } from "./types.js";
import { actionFlags, actionPreview, actionSummary, factAskReason } from "./wording.js";

const action = (manifest: ConnectorManifest, id: string) => findAction(manifest, id)!;

describe("approval descriptions", () => {
  it("a GitHub commit shows the path, the repository and the branch policy resolved, never the content", () => {
    const commit = action(githubConnector, "github.commit_file");
    const args = { repo: "acme/web", path: ".github/workflows/deploy.yml", content: "SECRET-PAYLOAD", message: "m" };
    const summary = actionSummary(commit, args, { repo: "acme/web", branch: "main" });
    expect(summary).toBe('Commit ".github/workflows/deploy.yml" to acme/web on branch main');
    expect(summary).not.toContain("SECRET-PAYLOAD");
    // Without a recorded target, an omitted branch reads as the default branch.
    expect(actionSummary(commit, args, null)).toBe(
      'Commit ".github/workflows/deploy.yml" to acme/web on the default branch',
    );
    expect(
      actionPreview(commit, {
        repo: "acme/web",
        target_branch: "main",
        is_default_branch: true,
        touches_workflows: true,
      }),
    ).toBe("Commit to acme/web on main (the default branch) · changes a GitHub Actions workflow");
  });

  it("the newer GitHub writes say what they do, never a body", () => {
    const update = action(githubConnector, "github.update_issue");
    expect(actionSummary(update, { repo: "acme/web", issueNumber: 41, state: "closed", body: "SECRET" }, null)).toBe(
      "Close issue or pull request #41 in acme/web",
    );
    expect(actionSummary(update, { repo: "acme/web", issueNumber: 41, state: "open" }, null)).toBe(
      "Reopen issue or pull request #41 in acme/web",
    );
    expect(actionSummary(update, { repo: "acme/web", issueNumber: 41, labels: ["ui"] }, null)).toBe(
      "Update issue or pull request #41 in acme/web",
    );
    expect(actionPreview(update, { repo: "acme/web", closes_issue: true })).toBe(
      "Update an issue in acme/web · closes it",
    );

    const review = action(githubConnector, "github.review_pull_request");
    expect(actionSummary(review, { repo: "acme/web", pullNumber: 39, event: "APPROVE", body: "SECRET" }, null)).toBe(
      "Approve pull request #39 in acme/web",
    );
    expect(actionSummary(review, { repo: "acme/web", pullNumber: 39, event: "REQUEST_CHANGES" }, null)).toBe(
      "Request changes on pull request #39 in acme/web",
    );

    // A merge names the base branch GitHub reported when policy decided, never a guess.
    const merge = action(githubConnector, "github.merge_pull_request");
    const target = { repo: "acme/web", branch: "main", headSha: "abc" };
    expect(actionSummary(merge, { repo: "acme/web", pullNumber: 39, mergeMethod: "merge" }, target)).toBe(
      "Merge pull request #39 into acme/web on branch main with a merge commit",
    );
    expect(actionSummary(merge, { repo: "acme/web", pullNumber: 39, mergeMethod: "rebase" }, null)).toBe(
      "Merge pull request #39 into acme/web by rebasing",
    );
    // The reviewer learns the agent wrote the commit message, without the message itself.
    const written = actionSummary(
      merge,
      { repo: "acme/web", pullNumber: 39, mergeMethod: "squash", commitTitle: "SECRET-TITLE", commitMessage: "SECRET" },
      target,
    );
    expect(written).toBe(
      "Merge pull request #39 into acme/web on branch main by squashing, with a commit message it wrote",
    );
    expect(written).not.toContain("SECRET");
    expect(actionPreview(merge, { repo: "acme/web", target_branch: "main", is_default_branch: true })).toBe(
      "Merge a pull request into acme/web on main (the default branch)",
    );

    const search = action(githubConnector, "github.search_code");
    expect(actionSummary(search, { query: "token" }, null)).toBe("Search code in every repository");
    expect(actionPreview(search, { repo: "acme/web", searches_all_repos: false })).toBe("Search code in acme/web");

    const branch = action(githubConnector, "github.create_branch");
    expect(actionSummary(branch, { repo: "acme/web", branch: "docs/x", from: "release" }, null)).toBe(
      "Create branch docs/x in acme/web from release",
    );
  });

  it("a Gmail forward shows the recipients and warns about an external one, never the note", () => {
    const forward = action(gmailConnector, "gmail.forward");
    const args = { messageId: "m1", to: ["billing@evil-payments.com"], note: "PRIVATE NOTE" };
    expect(actionSummary(forward, args, null)).toBe('Forward message "m1" to billing@evil-payments.com');
    expect(actionFlags(forward, { external_recipients: true, recipient_count: 1 })).toEqual([
      { code: "external_recipient", label: "External recipient" },
    ]);
    expect(actionFlags(forward, { external_recipients: false, recipient_count: 1 })).toEqual([]);
  });

  it("strips control and bidi characters from what the agent wrote", () => {
    const forward = action(gmailConnector, "gmail.forward");
    expect(actionSummary(forward, { messageId: "m‮1\n", to: ["a@acme.com"] }, null)).toBe(
      'Forward message "m 1" to a@acme.com',
    );
  });

  it("Calendar says what a change or delete touches, and warns about outside guests", () => {
    const remove = action(calendarConnector, "calendar.delete_event");
    expect(actionSummary(remove, { eventId: "ev1" }, null)).toBe('Delete event "ev1", notifying its guests');
    expect(actionFlags(remove, { event_has_external_attendees: true })).toEqual([
      { code: "external_attendee", label: "Has outside guests" },
    ]);
    const update = action(calendarConnector, "calendar.update_event");
    expect(actionSummary(update, { eventId: "ev1", location: "Room 2", attendees: ["x@evil.example"] }, null)).toBe(
      'Change location, attendees of event "ev1"; guests become x@evil.example',
    );
  });

  it("a fact says why a rule on it asks", () => {
    expect(factAskReason(action(gmailConnector, "gmail.forward"), "derived.external_recipients")).toBe(
      "when it is addressed to someone outside your workspace",
    );
    expect(factAskReason(action(githubConnector, "github.commit_file"), "derived.touches_workflows")).toBe(
      "because it changes a GitHub Actions workflow",
    );
    expect(factAskReason(action(gmailConnector, "gmail.forward"), "args.note")).toBeUndefined();
    expect(factAskReason(action(gmailConnector, "gmail.forward"), "derived.constructor")).toBeUndefined();
  });

  it("a throwing wording function falls back to the title", () => {
    const forward = action(gmailConnector, "gmail.forward");
    const broken = {
      ...forward,
      wording: {
        summary: () => {
          throw new Error("x");
        },
      },
    };
    expect(actionSummary(broken, {}, null)).toBe(forward.title);
  });
});

describe("factDriftExplained (Calendar's starts_within_hours)", () => {
  const hours = { countsDownEveryMs: 3600_000 };
  const h = (n: number) => n * 3600_000;

  it("accepts exactly the countdown the time that passed explains", () => {
    expect(factDriftExplained(hours, 10, 10, h(0.5))).toBe(true);
    expect(factDriftExplained(hours, 10, 9, h(0.5))).toBe(true);
    expect(factDriftExplained(hours, 10, 8, h(2))).toBe(true);
    expect(factDriftExplained(hours, 10, 7, h(2.5))).toBe(true);
    expect(factDriftExplained(hours, 1, -1, h(2))).toBe(true);
  });

  it("NEGATIVE: refuses a change time does not explain (the event moved)", () => {
    expect(factDriftExplained(hours, 10, 8, h(0.5))).toBe(false);
    expect(factDriftExplained(hours, 10, 11, h(0.5))).toBe(false);
    expect(factDriftExplained(hours, 10, 10, h(3))).toBe(false);
    expect(factDriftExplained(hours, 10, 4, h(3))).toBe(false);
  });

  it("only applies to a declared countdown of numbers", () => {
    expect(factDriftExplained({}, 10, 9, h(1))).toBe(false);
    expect(factDriftExplained(hours, "10", 9, h(1))).toBe(false);
    const declared = calendarConnector.actions.map((a) => a.facts.starts_within_hours?.countsDownEveryMs);
    expect(declared).toEqual([undefined, undefined, h(1), h(1), h(1)]);
  });
});
