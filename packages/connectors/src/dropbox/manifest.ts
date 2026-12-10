import { apiErrorKind, type ConnectorManifest } from "../types.js";
import {
  dropboxDeleteFile,
  dropboxGetFile,
  dropboxListFolder,
  dropboxMoveFile,
  dropboxSearchFiles,
  dropboxShareLink,
  dropboxUploadFile,
} from "./actions.js";
import { createDropboxClient, DropboxApiError, type DropboxClient } from "./client.js";
import { FakeDropboxClient } from "./fake.js";
import { demoDropbox } from "./seed.js";

export const dropboxConnector: ConnectorManifest<DropboxClient> = {
  id: "dropbox",
  name: "Dropbox",
  actions: [
    dropboxSearchFiles,
    dropboxListFolder,
    dropboxGetFile,
    dropboxUploadFile,
    dropboxMoveFile,
    dropboxShareLink,
    dropboxDeleteFile,
  ],
  description:
    "Agents can search, read and upload files, move and rename them, create shared links and delete files, with every request going through your rules.",
  verbLabels: {
    read: "Read files",
    create: "Upload files",
    update: "Move files",
    send: "Share links",
    delete: "Delete files",
  },
  connect: { provider: "dropbox", path: "/v1/connections/dropbox/start" },
  icon: "hard-drive",
  untrustedContent: "file contents and names",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeDropboxClient({ entries: demoDropbox() }),
  client: {
    create: ({ getAccessToken }) => createDropboxClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(DropboxApiError),
  },
};
