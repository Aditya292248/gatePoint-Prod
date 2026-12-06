import type { ConnectorManifest } from "../types.js";
import {
  commentIssue,
  commitFile,
  createIssue,
  createPullRequest,
  deleteBranch,
  getFile,
  listRepos,
  searchIssues,
} from "./actions.js";
import type { GitHubClient } from "./client.js";
import { FakeGitHubClient } from "./fake.js";
import { demoRepos } from "./seed.js";

export const githubConnector: ConnectorManifest<GitHubClient> = {
  id: "github",
  name: "GitHub",
  actions: [listRepos, getFile, searchIssues, createIssue, commentIssue, createPullRequest, commitFile, deleteBranch],
  description:
    "Agents can read code and issues, open issues and pull requests, commit files and delete branches, with every request going through your rules.",
  verbLabels: {
    read: "Read code and issues",
    create: "Open issues and PRs",
    send: "Commit files",
    delete: "Delete branches",
  },
  connect: { provider: "github", path: "/v1/connections/github/start" },
  icon: "github",
  untrustedContent: "issues, comments, files",
  fake: () => new FakeGitHubClient({ repos: demoRepos() }),
};
