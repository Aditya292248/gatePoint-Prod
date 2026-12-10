import { apiErrorKind, type ConnectorManifest } from "../types.js";
import { appendRows, clearRange, listSheets, readRange, updateRange } from "./actions.js";
import { createSheetsClient, SheetsApiError, type SheetsClient } from "./client.js";
import { FakeSheetsClient } from "./fake.js";
import { demoSheets } from "./seed.js";

export const sheetsConnector: ConnectorManifest<SheetsClient> = {
  id: "sheets",
  name: "Google Sheets",
  actions: [listSheets, readRange, appendRows, updateRange, clearRange],
  description:
    "Agents can read spreadsheets, add rows, write cells and clear ranges, with every request going through your rules.",
  verbLabels: {
    read: "Read sheets",
    create: "Add rows",
    update: "Write cells",
    delete: "Clear cells",
  },
  // The same Google connection as Gmail and Calendar, granted the Sheets scopes incrementally.
  connect: { provider: "google", path: "/v1/connections/google/start" },
  icon: "table",
  untrustedContent: "cell values",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeSheetsClient({ spreadsheets: demoSheets() }),
  client: {
    create: ({ getAccessToken }) => createSheetsClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(SheetsApiError),
  },
};
