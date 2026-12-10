import { apiErrorKind, type ConnectorManifest } from "../types.js";
import {
  assignIssue,
  commentIssue,
  createIssue,
  deleteIssue,
  getIssue,
  searchIssues,
  transitionIssue,
} from "./actions.js";
import { createJiraClient, JiraApiError, jiraCloudIdOf, type JiraClient } from "./client.js";
import { FakeJiraClient } from "./fake.js";

export const jiraConnector: ConnectorManifest<JiraClient> = {
  id: "jira",
  name: "Jira",
  actions: [searchIssues, getIssue, createIssue, commentIssue, transitionIssue, assignIssue, deleteIssue],
  description:
    "Agents can search and read Jira issues, create issues and comments, move issues through their workflow, assign them and delete them, with every request going through your rules.",
  verbLabels: {
    read: "Read issues",
    create: "Create issues and comments",
    update: "Change status and assignee",
    delete: "Delete issues",
  },
  // One Atlassian account connection; its grant names the Jira site (client.ts, pickJiraSite).
  connect: { provider: "atlassian", path: "/v1/connections/atlassian/start" },
  icon: "list",
  untrustedContent: "issue descriptions and comments",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeJiraClient(),
  client: {
    // The connection's account id names the site it was made for; the client acts on no other.
    create: ({ getAccessToken, accountId }) =>
      createJiraClient({
        getAccessToken: () => getAccessToken(),
        ...(accountId ? { pinnedCloudId: async () => jiraCloudIdOf(await accountId()) } : {}),
      }),
    errorKind: apiErrorKind(JiraApiError),
  },
};
