// A test-only second connector, "notes": an in-memory notebook per connection, registered next to
// Gmail to show the pipeline runs any registered connector. Not part of the gateway.
import { defineAction, type ConnectorManifest } from "@gatepoint/connectors";
import { z } from "zod";

import { defineConnector, type ConnectionRef, type RegisteredConnector } from "../pipeline/connectorRegistry";

export const NOTES_CONNECTOR_ID = "notes";
export const NOTES_SCOPES = { read: "notes.read", write: "notes.write" } as const;

export interface Note {
  id: string;
  title: string;
}

export interface NotesClient {
  list(): Promise<Note[]>;
  delete(noteId: string): Promise<void>;
}

/** Thrown by the client when the notes "upstream" does not answer in time. */
export class NotesTimeoutError extends Error {
  constructor() {
    super("The notes service did not answer in time.");
    this.name = "NotesTimeoutError";
  }
}

export class InMemoryNotes implements NotesClient {
  notes: Note[] = [
    { id: "n1", title: "Groceries" },
    { id: "n2", title: "Board meeting" },
  ];
  /** Set to make the next call throw (an upstream error). */
  failWith: Error | null = null;

  async list(): Promise<Note[]> {
    this.throwIfFailing();
    return this.notes.map((note) => ({ ...note }));
  }

  async delete(noteId: string): Promise<void> {
    this.throwIfFailing();
    this.notes = this.notes.filter((note) => note.id !== noteId);
  }

  private throwIfFailing() {
    if (this.failWith) throw this.failWith;
  }
}

const noteSchema = z.object({ id: z.string(), title: z.string() });

const listNotes = defineAction({
  id: "notes.list",
  connectorId: NOTES_CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "List notes",
  description: "Lists the user's notes. Use notes.delete to remove one.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: z.object({}).strict(),
  result: z.object({ notes: z.array(noteSchema) }),
  scopes: [NOTES_SCOPES.read],
  derive: () => ({}),
  facts: {},
  conditionArgs: {},
  execute: async ({ client }: { client: NotesClient }) => ({ notes: await client.list() }),
});

const deleteNote = defineAction({
  id: "notes.delete",
  connectorId: NOTES_CONNECTOR_ID,
  verb: "delete",
  riskTier: "DESTRUCTIVE",
  title: "Delete a note",
  description: "Deletes one of the user's notes.",
  annotations: { readOnlyHint: false, destructiveHint: true },
  args: z.object({ noteId: z.string().min(1) }).strict(),
  result: z.object({ deleted: z.string() }),
  scopes: [NOTES_SCOPES.read, NOTES_SCOPES.write],
  derive: (args) => ({ note_id: args.noteId }),
  facts: { note_id: { kind: "text", label: "Note id" } },
  conditionArgs: {},
  execute: async ({ client }: { client: NotesClient }, args) => {
    await client.delete(args.noteId);
    return { deleted: args.noteId };
  },
});

export const notesManifest: ConnectorManifest<NotesClient> = {
  id: NOTES_CONNECTOR_ID,
  name: "Notes",
  actions: [listNotes, deleteNote],
};

/** The notebooks behind each connection, and how often a client was built (an action ran). */
export const notesState = {
  notebooks: new Map<string, InMemoryNotes>(),
  clientsBuilt: 0,
  notebookFor(ref: ConnectionRef): InMemoryNotes {
    const key = `${ref.tenantId}|${ref.connectionId}`;
    let notebook = this.notebooks.get(key);
    if (!notebook) {
      notebook = new InMemoryNotes();
      this.notebooks.set(key, notebook);
    }
    return notebook;
  },
  reset() {
    this.notebooks.clear();
    this.clientsBuilt = 0;
  },
};

export const notesRegistration: RegisteredConnector = defineConnector<NotesClient>({
  manifest: notesManifest,
  // Its own provider key (Connection.connectorId "notes"): it has no connect flow, so tests create
  // its connections directly.
  provider: "notes",
  realClient: () => {
    throw new Error("The notes test connector has no real client.");
  },
  fakeClient: (ref) => {
    notesState.clientsBuilt++;
    return notesState.notebookFor(ref);
  },
  upstreamFailure: (error) =>
    error instanceof NotesTimeoutError ? { code: "upstream_timeout", message: error.message } : undefined,
});
