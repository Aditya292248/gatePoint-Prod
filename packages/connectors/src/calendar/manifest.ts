import type { ConnectorManifest } from "../types.js";
import { createEvent, deleteEvent, getEvent, listEvents, updateEvent } from "./actions.js";
import type { CalendarClient } from "./client.js";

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
  // The same Google sign-in as Gmail; the calendar scopes are added to it when the gateway wires this in.
  connect: { provider: "google", path: "/v1/connections/google/start" },
};
