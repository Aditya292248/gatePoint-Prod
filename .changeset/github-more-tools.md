---
"@gatepoint/connectors": minor
---

Add ten GitHub actions: `github.get_issue`, `github.list_pull_requests`, `github.get_pull_request`, `github.list_branches`, `github.list_commits` and `github.search_code` (READ), and `github.update_issue`, `github.review_pull_request`, `github.create_branch` and `github.merge_pull_request` (WRITE). A merge's target holds the base branch and head commit GitHub reported, a review's the head commit, and the new `closes_issue` and `approves` facts come with Ask presets. `GITHUB_PERMISSIONS` gains `pullRequestsRead`.
