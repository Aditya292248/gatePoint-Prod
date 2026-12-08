import { apiErrorKind, type ConnectorManifest } from "../types.js";
import { createEvent, deleteEvent, getEvent, listEvents, updateEvent } from "./actions.js";
import { CalendarApiError, createCalendarClient, type CalendarClient } from "./client.js";
import { FakeCalendarClient } from "./fake.js";
import { demoCalendar } from "./seed.js";

export const calendarConnector: ConnectorManifest<CalendarClient> = {
  id: "calendar",
  name: "Google Calendar",
  actions: [listEvents, getEvent, createEvent, updateEvent, deleteEvent],
  description:
    "Agents can read your calendar, create and change events, invite guests and cancel events, with every request going through your rules.",
  verbLabels: {
    read: "Read events",
    create: "Create events",
    update: "Change events",
    delete: "Delete events",
  },
  // The same Google connection as Gmail: connecting Calendar adds its scopes to that account's grant.
  connect: { provider: "google", path: "/v1/connections/google/start" },
  icon: "calendar",
  untrustedContent: "event descriptions",
  // Relative to now, so "tomorrow" is always tomorrow. The gateway keeps one per connection.
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeCalendarClient({ events: demoCalendar() }),
  client: {
    create: ({ getAccessToken }) => createCalendarClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(CalendarApiError),
  },
};
