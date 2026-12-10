import { apiErrorKind, type ConnectorManifest } from "../types.js";
import { createEvent, deleteEvent, getEvent, listEvents, updateEvent } from "./actions.js";
import { createOutlookCalendarClient, OutlookCalendarApiError, type OutlookCalendarClient } from "./client.js";
import { FakeOutlookCalendarClient } from "./fake.js";
import { demoOutlookCalendar } from "./seed.js";

export const outlookCalendarConnector: ConnectorManifest<OutlookCalendarClient> = {
  id: "outlook_calendar",
  name: "Outlook Calendar",
  actions: [listEvents, getEvent, createEvent, updateEvent, deleteEvent],
  description:
    "Agents can read your Outlook calendar, create and change events, invite guests and cancel events, with every request going through your rules.",
  verbLabels: {
    read: "Read events",
    create: "Create events",
    update: "Change events",
    delete: "Delete events",
  },
  // A Microsoft sign-in; the gateway's route for it comes with the connector kit's OAuth2 provider.
  connect: { provider: "microsoft", path: "/v1/connections/microsoft/start" },
  icon: "calendar",
  untrustedContent: "event descriptions",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeOutlookCalendarClient({ events: demoOutlookCalendar() }),
  client: {
    create: ({ getAccessToken }) => createOutlookCalendarClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(OutlookCalendarApiError),
  },
};
