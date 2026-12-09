import { apiErrorKind, type ConnectorManifest } from "../types.js";
import { driveCreateFile, driveDeleteFile, driveGetFile, driveSearchFiles, driveShareFile } from "./actions.js";
import { createDriveClient, DriveApiError, type DriveClient } from "./client.js";
import { FakeDriveClient } from "./fake.js";
import { demoDrive } from "./seed.js";

export const driveConnector: ConnectorManifest<DriveClient> = {
  id: "drive",
  name: "Google Drive",
  actions: [driveSearchFiles, driveGetFile, driveCreateFile, driveShareFile, driveDeleteFile],
  description:
    "Agents can search and read files, create text files and Docs, share files and move them to the trash, with every request going through your rules.",
  verbLabels: { read: "Read files", create: "Create files", send: "Share files", delete: "Trash files" },
  // The same Google connection as Gmail; connecting Drive asks Google for the Drive scopes its actions
  // need, on top of what the connection already has (incremental consent).
  connect: { provider: "google", path: "/v1/connections/google/start" },
  icon: "hard-drive",
  untrustedContent: "file contents and names",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeDriveClient({ files: demoDrive() }),
  client: {
    create: ({ getAccessToken }) => createDriveClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(DriveApiError),
  },
};
