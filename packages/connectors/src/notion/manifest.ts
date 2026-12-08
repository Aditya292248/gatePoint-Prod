import { apiErrorKind, type ConnectorManifest } from "../types.js";
import { appendNotionBlocks, archiveNotionPage, createNotionPage, getNotionPage, searchNotion } from "./actions.js";
import { createNotionClient, NotionApiError, type NotionClient } from "./client.js";
import { FakeNotionClient } from "./fake.js";
import { demoNotion } from "./seed.js";

// Notion's public-integration OAuth has no scopes: the integration's capabilities are fixed in its
// settings, and the person connecting picks which pages Gatepoint may reach (and everything under them).
export const notionConnector: ConnectorManifest<NotionClient> = {
  id: "notion",
  name: "Notion",
  actions: [searchNotion, getNotionPage, createNotionPage, appendNotionBlocks, archiveNotionPage],
  description:
    "Agents can search and read the pages you share with Gatepoint, create pages, add to them and move them to the trash, with every request going through your rules.",
  verbLabels: {
    read: "Read pages",
    create: "Create pages",
    update: "Add to pages",
    delete: "Archive pages",
  },
  connect: { provider: "notion", path: "/v1/connections/notion/start" },
  icon: "file-text",
  untrustedContent: "page contents",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeNotionClient(demoNotion()),
  client: {
    create: ({ getAccessToken }) => createNotionClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(NotionApiError),
  },
};
