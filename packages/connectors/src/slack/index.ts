export { slackConnector } from "./manifest.js";
export {
  addReaction as slackAddReaction,
  channelRefSchema as slackChannelRefSchema,
  isExternalSlackUser,
  isSlackChannelRef,
  isWithheldSearchMatch as isWithheldSlackSearchMatch,
  listChannels as slackListChannels,
  mentionsEveryone as slackMentionsEveryone,
  postMessage as slackPostMessage,
  readHistory as slackReadHistory,
  replyInThread as slackReplyInThread,
  resolveChannel as resolveSlackChannel,
  searchMessages as slackSearchMessages,
  type SlackChannelUpstream,
} from "./actions.js";
export * from "./client.js";
export { FakeSlackClient, FakeSlackExecutor, type FakeSlackWrite } from "./fake.js";
export {
  demoSlack,
  SLACK_DEMO_IDS,
  SLACK_DEMO_INJECTION_CHANNEL,
  SLACK_DEMO_INJECTION_TS,
  SLACK_DEMO_TENANT_DOMAINS,
  type SlackSeed,
} from "./seed.js";
export { SLACK_WORDING } from "./wording.js";
