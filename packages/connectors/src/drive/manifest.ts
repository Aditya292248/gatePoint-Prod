import type { ConnectorManifest } from "../types.js";
import { driveCreateFile, driveDeleteFile, driveGetFile, driveSearchFiles, driveShareFile } from "./actions.js";
import type { DriveClient } from "./client.js";

export const driveConnector: ConnectorManifest<DriveClient> = {
  id: "drive",
  name: "Google Drive",
  actions: [driveSearchFiles, driveGetFile, driveCreateFile, driveShareFile, driveDeleteFile],
  description:
    "Agents can search and read files, create text files and Docs, share files and move them to the trash, with every request going through your rules.",
  verbLabels: { read: "Read files", create: "Create files", send: "Share files", delete: "Trash files" },
  // The same Google connection as Gmail; the wiring PR adds the Drive scopes to it.
  connect: { provider: "google", path: "/v1/connections/google/start" },
};
