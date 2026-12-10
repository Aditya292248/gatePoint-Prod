import { apiErrorKind, type ConnectorManifest } from "../types.js";
import { archiveIssue, commentIssue, createIssue, getIssue, searchIssues, updateIssue } from "./actions.js";
import { createLinearClient, LinearApiError, type LinearClient } from "./client.js";
import { FakeLinearClient } from "./fake.js";
import { demoLinear } from "./seed.js";

export const linearConnector: ConnectorManifest<LinearClient> = {
  id: "linear",
  name: "Linear",
  actions: [searchIssues, getIssue, createIssue, commentIssue, updateIssue, archiveIssue],
  description:
    "Agents can search and read issues, create issues and comments, change state, assignee, priority and labels, and archive issues, with every request going through your rules.",
  verbLabels: {
    read: "Read issues",
    create: "Create issues and comments",
    update: "Change issues",
    delete: "Archive issues",
  },
  connect: { provider: "linear", path: "/v1/connections/linear/start" },
  icon: "list",
  untrustedContent: "issue descriptions and comments",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeLinearClient(demoLinear()),
  client: {
    create: ({ getAccessToken }) => createLinearClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(LinearApiError),
  },
};
