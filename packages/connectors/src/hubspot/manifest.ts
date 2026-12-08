import { apiErrorKind, type ConnectorManifest } from "../types.js";
import { addNote, archiveRecord, createContact, getRecord, searchRecords, updateDeal } from "./actions.js";
import { createHubSpotClient, HubSpotApiError, type HubSpotClient } from "./client.js";
import { FakeHubSpotClient } from "./fake.js";

export const hubspotConnector: ConnectorManifest<HubSpotClient> = {
  id: "hubspot",
  name: "HubSpot",
  actions: [searchRecords, getRecord, createContact, updateDeal, addNote, archiveRecord],
  description:
    "Agents can search and read contacts, companies and deals, create contacts, move deals through their pipeline, add notes and archive records, with every request going through your rules.",
  verbLabels: {
    read: "Read CRM records",
    create: "Create contacts and notes",
    update: "Change deals",
    delete: "Archive records",
  },
  connect: { provider: "hubspot", path: "/v1/connections/hubspot/start" },
  untrustedContent: "CRM records and notes",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeHubSpotClient(),
  client: {
    create: ({ getAccessToken }) => createHubSpotClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(HubSpotApiError),
  },
};
