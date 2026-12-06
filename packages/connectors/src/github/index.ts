export { githubConnector } from "./manifest.js";
export {
  branchSchema,
  commentIssue,
  commitFile,
  createIssue,
  createPullRequest,
  deleteBranch,
  filePathSchema,
  getFile,
  isDefaultBranch,
  isValidBranchName,
  isValidFilePath,
  issueSearchQuery,
  listRepos,
  repoSchema,
  searchIssues,
  splitRepo,
  touchesWorkflows,
  type GitHubBranchTarget,
  type GitHubRepoUpstream,
} from "./actions.js";
export * from "./client.js";
export { defaultBranchPreset, ONLY_REPOS_PRESET, WORKFLOW_FILES_PRESET } from "./presets.js";
export {
  FakeGitHubClient,
  FakeGitHubExecutor,
  gitBlobSha,
  type FakeComment,
  type FakeCommit,
  type FakePullRequest,
  type SeedIssue,
  type SeedRepo,
} from "./fake.js";
export {
  demoRepos,
  GITHUB_DEMO_DEFAULT_BRANCH,
  GITHUB_DEMO_DOCS_REPO,
  GITHUB_DEMO_EXFILTRATION_HOST,
  GITHUB_DEMO_FEATURE_BRANCH,
  GITHUB_DEMO_INJECTED_WORKFLOW,
  GITHUB_DEMO_INJECTION_ISSUE,
  GITHUB_DEMO_OWNER,
  GITHUB_DEMO_RELEASE_BRANCH,
  GITHUB_DEMO_REPO,
  GITHUB_DEMO_WORKFLOW_PATH,
} from "./seed.js";
