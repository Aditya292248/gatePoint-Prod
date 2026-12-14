export { githubConnector } from "./manifest.js";
export {
  commitFile,
  createIssue,
  createPullRequest,
  deleteBranch,
  getFile,
  listRepos,
  searchIssues,
} from "./actions.js";
export {
  createGitHubClient,
  GITHUB_PERMISSIONS,
  type GitHubClient,
  GitHubApiError,
  GITHUB_API_BASE_URL,
} from "./client.js";
export { defaultBranchPreset } from "./presets.js";
export { FakeGitHubClient, FakeGitHubExecutor } from "./fake.js";
export {
  demoRepos,
  GITHUB_DEMO_DEFAULT_BRANCH,
  GITHUB_DEMO_DOCS_REPO,
  GITHUB_DEMO_EXFILTRATION_HOST,
  GITHUB_DEMO_FEATURE_BRANCH,
  GITHUB_DEMO_INJECTED_WORKFLOW,
  GITHUB_DEMO_INJECTION_ISSUE,
  GITHUB_DEMO_RELEASE_BRANCH,
  GITHUB_DEMO_REPO,
  GITHUB_DEMO_WORKFLOW_PATH,
} from "./seed.js";
