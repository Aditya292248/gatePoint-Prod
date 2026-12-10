import { apiErrorKind, type ConnectorManifest } from "../types.js";
import { addReaction, listChannels, postMessage, readHistory, replyInThread, searchMessages } from "./actions.js";
import { createSlackClient, SlackApiError, type SlackClient } from "./client.js";
import { FakeSlackClient } from "./fake.js";
import { demoSlack } from "./seed.js";

export const slackConnector: ConnectorManifest<SlackClient> = {
  id: "slack",
  name: "Slack",
  actions: [listChannels, readHistory, searchMessages, postMessage, replyInThread, addReaction],
  description:
    "Agents can list channels, read and search messages, post messages, reply in threads and add reactions as you, with every request going through your rules.",
  verbLabels: {
    read: "Read messages",
    send: "Post messages",
    create: "Add reactions",
  },
  // A user token (OAuth v2 user scopes) from the same Slack app that sends approval requests.
  connect: { provider: "slack", path: "/v1/connections/slack/start" },
  untrustedContent: "Slack messages",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeSlackClient(demoSlack()),
  client: {
    create: ({ getAccessToken }) => createSlackClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(SlackApiError),
  },
};
