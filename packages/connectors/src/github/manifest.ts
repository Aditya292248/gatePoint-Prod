import type { ConnectorManifest } from "../types.js";
import {
  commentIssue,
  commitFile,
  createBranch,
  createIssue,
  createPullRequest,
  deleteBranch,
  getFile,
  getIssue,
  getPullRequest,
  listBranches,
  listCommits,
  listPullRequests,
  listRepos,
  mergePullRequest,
  reviewPullRequest,
  searchCode,
  searchIssues,
  updateIssue,
} from "./actions.js";
import type { GitHubClient } from "./client.js";
import { FakeGitHubClient } from "./fake.js";
import { demoRepos } from "./seed.js";

export const githubConnector: ConnectorManifest<GitHubClient> = {
  id: "github",
  name: "GitHub",
  actions: [
    listRepos,
    getFile,
    searchIssues,
    createIssue,
    commentIssue,
    createPullRequest,
    commitFile,
    deleteBranch,
    getIssue,
    listPullRequests,
    getPullRequest,
    listBranches,
    listCommits,
    searchCode,
    updateIssue,
    reviewPullRequest,
    createBranch,
    mergePullRequest,
  ],
  description:
    "Agents can read code, issues and pull requests, open and update issues, open, review and merge pull requests, create branches, commit files and delete branches, with every request going through your rules.",
  verbLabels: {
    read: "Read code, issues and PRs",
    create: "Open issues, PRs, reviews and branches",
    update: "Update issues",
    send: "Commit files and merge PRs",
    delete: "Delete branches",
  },
  connect: { provider: "github", path: "/v1/connections/github/start" },
  icon: "github",
  untrustedContent: "issues, comments, files",
  fake: () => new FakeGitHubClient({ repos: demoRepos() }),
};
