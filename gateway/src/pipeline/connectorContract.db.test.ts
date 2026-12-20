// The connector contract, as one suite connectors run through the real pipeline: Gmail, GitHub,
// Calendar, Jira, Dropbox, HubSpot, Drive, Sheets, Outlook Mail, Outlook Calendar, Slack, Notion and
// Linear, Supabase (registered from CONNECTORS) and the test-only Notes connector. A connector joins by adding
// one fixture below; the cases for lookups and approval-time changes run only for connectors whose
// actions have them.
//
// Every connector client is wrapped in a probe that counts provider calls per connection and can make
// the next call fail, so the cases can say "no provider call was made" and "this error maps to that
// failure code" for any connector, with no hook of its own.
//
// What each connector must do:
// - discovery: tools/list shows only the actions its connection's scopes cover;
// - a direct call to a tool hidden for missing scopes is refused, with no provider call;
// - an unconditional Block is denied with zero provider calls (not even a lookup);
// - facts come from trusted upstream lookups, not from what the agent wrote;
// - an approved call whose upstream target changed while it waited is not run (facts_changed);
// - each connection (and tenant) has its own upstream state;
// - its client's errors map to the right failure codes.
import { randomBytes } from "crypto";
import {
  CALENDAR_DEMO_BOARD_MEETING_ID,
  CALENDAR_SCOPES,
  CalendarApiError,
  DROPBOX_DEMO_PLAN_PATH,
  DROPBOX_DEMO_PRESS_KIT_PATH,
  DROPBOX_SCOPES,
  DropboxApiError,
  FakeCalendarClient,
  FakeDropboxClient,
  FakeGitHubClient,
  FakeGmailClient,
  GITHUB_DEMO_REPO,
  GITHUB_DEMO_RELEASE_BRANCH,
  GITHUB_PERMISSIONS,
  GitHubApiError,
  GMAIL_SCOPES,
  GmailApiError,
  JIRA_SCOPES,
  JiraApiError,
  type FakeJiraClient,
  HUBSPOT_DEMO_IDS,
  HUBSPOT_SCOPES,
  HubSpotApiError,
  mcpToolName,
  type FakeHubSpotClient,
  DRIVE_DEMO_BOARD_DECK_ID,
  DRIVE_DEMO_BOILERPLATE_ID,
  DRIVE_DEMO_PRESS_KIT_FOLDER_ID,
  DRIVE_DEMO_Q4_FOLDER_ID,
  DRIVE_DEMO_ROOT_ID,
  DRIVE_SCOPES,
  DriveApiError,
  type FakeDriveClient,
  SHEETS_DEMO_CUSTOMERS_ID,
  SHEETS_DEMO_CUSTOMERS_TAB,
  SHEETS_SCOPES,
  SheetsApiError,
  type FakeSheetsClient,
  OUTLOOK_MAIL_DEMO_PROMPT_MESSAGE_ID,
  OUTLOOK_MAIL_SCOPES,
  OutlookMailApiError,
  type FakeOutlookMailClient,
  OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID,
  OUTLOOK_CALENDAR_DEMO_ONE_ON_ONE_SERIES_IDS,
  OUTLOOK_CALENDAR_SCOPES,
  OutlookCalendarApiError,
  type FakeOutlookCalendarClient,
  SLACK_CONVERSATION_READ_SCOPES,
  SLACK_DEMO_IDS,
  SLACK_SCOPES,
  SlackApiError,
  type FakeSlackClient,
  type SlackChannel,
  NOTION_CAPABILITIES,
  NOTION_DEMO_ENGINEERING_PAGE,
  NOTION_DEMO_ONCALL_PAGE,
  NOTION_DEMO_SHARED_WITH_VENDORS_PAGE,
  NOTION_DEMO_VENDOR_ONBOARDING_PAGE,
  NotionApiError,
  type FakeNotionClient,
  LINEAR_SCOPES,
  LinearApiError,
  SUPABASE_DEMO_BRANCH_REF,
  SUPABASE_SCOPES,
  SupabaseApiError,
  type FakeSupabaseClient,
  type FakeLinearClient,
} from "@gatepoint/connectors";
import { MembershipRole, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";
import type { InMemoryNotes } from "../test/fakeNotesConnector";
import type { ConnectionRef, RegisteredConnector } from "./connectorRegistry";

/** Provider calls made through one connection's client, and an error to throw on the next one. */
interface Probe {
  calls: number;
  failNext?: unknown;
  /** The connector's own client behind the probe, for reading its state. */
  inner?: unknown;
}

const probes = vi.hoisted(() => new Map<string, Probe>());

vi.mock("./connectors", async (importOriginal) => {
  const original = await importOriginal<typeof import("./connectors")>();
  const { CONNECTORS } = await import("@gatepoint/connectors");
  const { createConnectorRegistry } = await import("./connectorRegistry");
  const { notesRegistration } = await import("../test/fakeNotesConnector");

  const probeOf = (connectorId: string, ref: ConnectionRef) => {
    const key = `${connectorId}|${ref.tenantId}|${ref.connectionId}`;
    let probe = probes.get(key);
    if (!probe) probes.set(key, (probe = { calls: 0 }));
    return probe;
  };
  // Every method call on the client counts as a provider call; failNext makes the next one throw.
  const instrument = (registration: RegisteredConnector): RegisteredConnector => ({
    ...registration,
    fakeClient: (ref, log) => {
      const inner = registration.fakeClient(ref, log) as object;
      const probe = probeOf(registration.manifest.id, ref);
      probe.inner = inner;
      return new Proxy(inner, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver) as unknown;
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            probe.calls += 1;
            if (probe.failNext !== undefined) {
              const error = probe.failNext;
              probe.failNext = undefined;
              throw error;
            }
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    },
  });
  const registrations = [...original.registrationsFor(CONNECTORS), notesRegistration];
  return { ...original, connectorRegistry: createConnectorRegistry(registrations.map(instrument)) };
});

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction, ExecuteActionError } = await import("./executeAction");
const { executeApprovedCall } = await import("../approvals/execute");
const { decide } = await import("../approvals/decide");
const { listToolsFor } = await import("../mcp/tools");
const { connectAvailable } = await import("../connections/providers");
const { connectorRegistry } = await import("./connectors");
const { saveGridCell, seedGridDefaults } = await import("../policies/gridCells");
const { createLogger } = await import("../lib/logger");
const { NOTES_SCOPES, NotesTimeoutError } = await import("../test/fakeNotesConnector");

const log = createLogger({ level: "silent" });

interface Call {
  actionId: string;
  args: Record<string, unknown>;
}

interface ContractFixture {
  connectorId: string;
  /** Connection.connectorId of its connections: the provider. */
  connectionKey: string;
  scopes: {
    /** Covers `read` but not `hidden`. */
    partial: string[];
    full: string[];
  };
  /** An action its read scopes cover, Allowed by default. */
  read: Call;
  /** An action the partial scopes do not cover. */
  hidden: Call;
  /** A write, run in the isolation case and blocked in the zero-call case. */
  write: Call;
  /** Whether `write` left a visible change in the connection's own upstream state. */
  wrote(client: unknown): boolean;
  /** Errors its client throws, and the failure code each must map to. */
  errors: { error: () => unknown; code: string }[];
  /** For a connector with lookups: a call whose facts come from upstream, and what they must say. */
  lookup?: Call & { expect: Record<string, unknown> };
  /** For a connector with lookups: a held call, and a change upstream that must void its approval. */
  targetChange?: Call & { change(client: unknown): void | Promise<void> };
}

const ALL_GITHUB = Object.values(GITHUB_PERMISSIONS);

const FIXTURES: ContractFixture[] = [
  {
    connectorId: "gmail",
    connectionKey: "google",
    scopes: {
      partial: [GMAIL_SCOPES.readonly],
      full: [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send],
    },
    read: { actionId: "gmail.search_messages", args: {} },
    hidden: { actionId: "gmail.create_draft", args: { to: ["dan@acme.com"], subject: "Q4", body: "Numbers." } },
    write: { actionId: "gmail.create_draft", args: { to: ["dan@acme.com"], subject: "Q4", body: "Numbers." } },
    wrote: (client) => (client as FakeGmailClient).drafts.length > 0,
    errors: [{ error: () => new GmailApiError(500, "Gmail broke"), code: "upstream_error" }],
  },
  {
    connectorId: "github",
    connectionKey: "github",
    scopes: { partial: [GITHUB_PERMISSIONS.metadataRead, GITHUB_PERMISSIONS.contentsRead], full: ALL_GITHUB },
    read: { actionId: "github.get_file", args: { repo: GITHUB_DEMO_REPO, path: "README.md" } },
    hidden: { actionId: "github.create_issue", args: { repo: GITHUB_DEMO_REPO, title: "Hi" } },
    write: {
      actionId: "github.commit_file",
      args: {
        repo: GITHUB_DEMO_REPO,
        path: "docs/a.md",
        content: "A",
        message: "Add a",
        branch: GITHUB_DEMO_RELEASE_BRANCH,
      },
    },
    wrote: (client) =>
      (client as FakeGitHubClient).fileText(GITHUB_DEMO_REPO, GITHUB_DEMO_RELEASE_BRANCH, "docs/a.md") === "A",
    errors: [
      { error: () => new GitHubApiError(500, "GitHub broke"), code: "upstream_error" },
      { error: () => new GitHubApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent writes the repository in another case and leaves the branch out: the facts are
    // GitHub's canonical name and real default branch.
    lookup: {
      actionId: "github.commit_file",
      args: { repo: "ACME/Web", path: "docs/b.md", content: "B", message: "Add b" },
      expect: { repo: "acme/web", target_branch: "main", is_default_branch: true },
    },
    targetChange: {
      actionId: "github.commit_file",
      args: { repo: GITHUB_DEMO_REPO, path: "docs/c.md", content: "C", message: "Add c" },
      change: (client) => (client as FakeGitHubClient).setDefaultBranch(GITHUB_DEMO_REPO, GITHUB_DEMO_RELEASE_BRANCH),
    },
  },
  {
    connectorId: "notes",
    connectionKey: "notes",
    scopes: { partial: [NOTES_SCOPES.read], full: [NOTES_SCOPES.read, NOTES_SCOPES.write] },
    read: { actionId: "notes.list", args: {} },
    hidden: { actionId: "notes.delete", args: { noteId: "n1" } },
    write: { actionId: "notes.delete", args: { noteId: "n1" } },
    wrote: (client) => !(client as InMemoryNotes).notes.some((note) => note.id === "n1"),
    errors: [{ error: () => new NotesTimeoutError(), code: "upstream_timeout" }],
  },
  {
    connectorId: "calendar",
    connectionKey: "google",
    scopes: { partial: [CALENDAR_SCOPES.eventsReadonly], full: [CALENDAR_SCOPES.events] },
    read: { actionId: "calendar.list_events", args: {} },
    hidden: {
      actionId: "calendar.create_event",
      args: { title: "x", start: "2027-01-05T10:00:00Z", end: "2027-01-05T11:00:00Z" },
    },
    write: { actionId: "calendar.update_event", args: { eventId: CALENDAR_DEMO_BOARD_MEETING_ID, location: "Room 9" } },
    wrote: (client) => (client as FakeCalendarClient).event(CALENDAR_DEMO_BOARD_MEETING_ID)?.location === "Room 9",
    errors: [
      { error: () => new CalendarApiError(500, "Calendar broke"), code: "upstream_error" },
      { error: () => new CalendarApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent names only the event: who is on it comes from Google.
    lookup: {
      actionId: "calendar.delete_event",
      args: { eventId: CALENDAR_DEMO_BOARD_MEETING_ID },
      // Four guests from acme.com; the boardroom is a resource, not a guest.
      expect: { attendee_count: 4, attendee_domains: ["acme.com"], event_has_external_attendees: false },
    },
    // The event is moved while the change waits for approval.
    targetChange: {
      actionId: "calendar.update_event",
      args: { eventId: CALENDAR_DEMO_BOARD_MEETING_ID, location: "Room 2" },
      change: async (client) => {
        const calendar = client as FakeCalendarClient;
        const event = calendar.event(CALENDAR_DEMO_BOARD_MEETING_ID)!;
        const shift = (time: { dateTime?: string }) => ({
          ...time,
          dateTime: new Date(Date.parse(time.dateTime!) + 30 * 3600_000).toISOString(),
        });
        await calendar.patchEvent({
          calendarId: "primary",
          eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
          patch: { start: shift(event.start), end: shift(event.end) },
          sendUpdates: "none",
        });
      },
    },
  },
  {
    connectorId: "jira",
    connectionKey: "atlassian",
    scopes: { partial: [JIRA_SCOPES.read], full: [JIRA_SCOPES.read, JIRA_SCOPES.write, JIRA_SCOPES.readUser] },
    read: { actionId: "jira.search_issues", args: { project: "ENG" } },
    hidden: { actionId: "jira.comment_issue", args: { issue: "ENG-1", body: "Hi" } },
    write: { actionId: "jira.comment_issue", args: { issue: "ENG-1", body: "Seen it" } },
    wrote: (client) => (client as FakeJiraClient).writes.some((write) => write.kind === "comment"),
    errors: [
      { error: () => new JiraApiError(500, "Jira broke"), code: "upstream_error" },
      { error: () => new JiraApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent spells the project in lower case and the type in upper case: the facts are Jira's.
    lookup: {
      actionId: "jira.create_issue",
      args: { project: "eng", issueType: "BUG", summary: "Broken" },
      expect: { project_key: "ENG", issue_type: "bug" },
    },
    // The issue is moved to another project while the comment waits for approval.
    targetChange: {
      actionId: "jira.comment_issue",
      args: { issue: "ENG-1", body: "Later" },
      change: (client) => {
        (client as FakeJiraClient).issue("ENG-1")!.projectKey = "SEC";
      },
    },
  },
  {
    connectorId: "dropbox",
    connectionKey: "dropbox",
    scopes: { partial: [DROPBOX_SCOPES.metadataRead], full: Object.values(DROPBOX_SCOPES) },
    read: { actionId: "dropbox.list_folder", args: { folder: "/Work" } },
    hidden: { actionId: "dropbox.upload_file", args: { path: "/Work/b.md", content: "B" } },
    write: { actionId: "dropbox.upload_file", args: { path: "/Work/c.md", content: "C" } },
    wrote: (client) => (client as FakeDropboxClient).entry("/work/c.md") !== undefined,
    errors: [
      { error: () => new DropboxApiError(500, "Dropbox broke"), code: "upstream_error" },
      { error: () => new DropboxApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
      { error: () => new DropboxApiError(429, "Slow down", "rate_limited"), code: "upstream_error" },
    ],
    // The agent asks for a team link; Dropbox says the file already has a public one.
    lookup: {
      actionId: "dropbox.share_link",
      args: { path: "/PUBLIC/press KIT.md", audience: "team" },
      expect: { path: DROPBOX_DEMO_PRESS_KIT_PATH.toLowerCase(), top_folder: "/public", link_is_public: true },
    },
    // Someone makes the plan public while a team link to it waits for approval.
    targetChange: {
      actionId: "dropbox.share_link",
      args: { path: DROPBOX_DEMO_PLAN_PATH, audience: "team" },
      change: async (client) => {
        await (client as FakeDropboxClient).createSharedLink({ path: DROPBOX_DEMO_PLAN_PATH, audience: "public" });
      },
    },
  },
  {
    connectorId: "hubspot",
    connectionKey: "hubspot",
    scopes: {
      partial: [HUBSPOT_SCOPES.contactsRead, HUBSPOT_SCOPES.companiesRead, HUBSPOT_SCOPES.dealsRead],
      full: Object.values(HUBSPOT_SCOPES),
    },
    read: { actionId: "hubspot.get_record", args: { objectType: "deals", recordId: HUBSPOT_DEMO_IDS.salesDeal } },
    hidden: { actionId: "hubspot.create_contact", args: { email: "sam@globex.example" } },
    write: { actionId: "hubspot.update_deal", args: { dealId: HUBSPOT_DEMO_IDS.salesDeal, dealname: "Renamed" } },
    wrote: (client) =>
      (client as FakeHubSpotClient).record("deals", HUBSPOT_DEMO_IDS.salesDeal)?.properties.dealname === "Renamed",
    errors: [
      { error: () => new HubSpotApiError(500, "HubSpot broke"), code: "upstream_error" },
      { error: () => new HubSpotApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent names the stage by its label and leaves the pipeline out: both come from HubSpot.
    lookup: {
      actionId: "hubspot.update_deal",
      args: { dealId: HUBSPOT_DEMO_IDS.renewalDeal, stage: "Renewed" },
      expect: { deal_pipeline: "1104423", new_deal_stage: "1104425", closes_deal: true, moves_pipeline: false },
    },
    // Someone moves the deal to the renewals pipeline while the change waits for approval.
    targetChange: {
      actionId: "hubspot.update_deal",
      args: { dealId: HUBSPOT_DEMO_IDS.salesDeal, amount: 50000 },
      change: (client) => {
        const hubspot = client as FakeHubSpotClient;
        hubspot.setProperty("deals", HUBSPOT_DEMO_IDS.salesDeal, "pipeline", "1104423");
        hubspot.setProperty("deals", HUBSPOT_DEMO_IDS.salesDeal, "dealstage", "1104424");
      },
    },
  },
  {
    connectorId: "drive",
    connectionKey: "google",
    scopes: { partial: [DRIVE_SCOPES.readonly], full: [DRIVE_SCOPES.full] },
    read: { actionId: "drive.search_files", args: {} },
    hidden: { actionId: "drive.create_file", args: { name: "Notes", content: "Hi" } },
    write: { actionId: "drive.create_file", args: { name: "Contract notes", content: "Signed." } },
    wrote: (client) => (client as FakeDriveClient).created.some((file) => file.name === "Contract notes"),
    errors: [
      { error: () => new DriveApiError(500, "Drive broke"), code: "upstream_error" },
      { error: () => new DriveApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent shares a doc with one colleague: Drive says the folder it sits in is open to anyone
    // with the link, and where the doc is.
    lookup: {
      actionId: "drive.share_file",
      args: { fileId: DRIVE_DEMO_BOILERPLATE_ID, type: "user", emailAddress: "cfo@acme.com" },
      expect: {
        file_id: DRIVE_DEMO_BOILERPLATE_ID,
        parent_folder_id: DRIVE_DEMO_PRESS_KIT_FOLDER_ID,
        ancestor_folder_ids: [DRIVE_DEMO_PRESS_KIT_FOLDER_ID, DRIVE_DEMO_ROOT_ID],
        ancestry_complete: true,
        shares_externally: false,
        makes_public: true,
      },
    },
    // Someone opens the Q4 folder to anyone with the link while a share of the deck in it waits.
    targetChange: {
      actionId: "drive.share_file",
      args: { fileId: DRIVE_DEMO_BOARD_DECK_ID, type: "user", emailAddress: "cfo@acme.com" },
      change: async (client) => {
        await (client as FakeDriveClient).createPermission({
          fileId: DRIVE_DEMO_Q4_FOLDER_ID,
          permission: { type: "anyone", role: "reader" },
          sendNotificationEmail: false,
        });
      },
    },
  },
  {
    connectorId: "sheets",
    connectionKey: "google",
    scopes: { partial: [SHEETS_SCOPES.spreadsheetsReadonly], full: [SHEETS_SCOPES.spreadsheets] },
    read: { actionId: "sheets.list_sheets", args: { spreadsheetId: SHEETS_DEMO_CUSTOMERS_ID } },
    hidden: {
      actionId: "sheets.append_rows",
      args: { spreadsheetId: SHEETS_DEMO_CUSTOMERS_ID, range: SHEETS_DEMO_CUSTOMERS_TAB, values: [["x"]] },
    },
    write: {
      actionId: "sheets.update_range",
      args: { spreadsheetId: SHEETS_DEMO_CUSTOMERS_ID, range: "Customers!G2", values: [["priya@acme.com"]] },
    },
    wrote: (client) => (client as FakeSheetsClient).cell(SHEETS_DEMO_CUSTOMERS_ID, "Customers!G2") === "priya@acme.com",
    errors: [
      { error: () => new SheetsApiError(500, "Sheets broke"), code: "upstream_error" },
      { error: () => new SheetsApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent spells the tab in lower case and says nothing of what is there: the tab's real name and
    // the name already in B2 come from Sheets.
    lookup: {
      actionId: "sheets.update_range",
      args: { spreadsheetId: SHEETS_DEMO_CUSTOMERS_ID, range: "customers!B2", values: [["Ana S."]] },
      expect: { sheet_title: SHEETS_DEMO_CUSTOMERS_TAB, overwrites_nonempty: true, writes_formula: false },
    },
    // Someone fills the empty cell while a write to it waits for approval.
    targetChange: {
      actionId: "sheets.update_range",
      args: { spreadsheetId: SHEETS_DEMO_CUSTOMERS_ID, range: "Customers!G3", values: [["dan@acme.com"]] },
      change: async (client) => {
        await (client as FakeSheetsClient).updateValues({
          spreadsheetId: SHEETS_DEMO_CUSTOMERS_ID,
          range: "Customers!G3",
          values: [["sam@acme.com"]],
        });
      },
    },
  },
  {
    connectorId: "outlook_mail",
    connectionKey: "microsoft",
    scopes: {
      partial: [OUTLOOK_MAIL_SCOPES.read],
      full: [OUTLOOK_MAIL_SCOPES.read, OUTLOOK_MAIL_SCOPES.readWrite, OUTLOOK_MAIL_SCOPES.send],
    },
    read: { actionId: "outlook_mail.search_messages", args: {} },
    hidden: {
      actionId: "outlook_mail.create_draft",
      args: { to: ["dan@acme.com"], subject: "Q4", body: "Numbers." },
    },
    write: {
      actionId: "outlook_mail.create_draft",
      args: { to: ["dan@acme.com"], subject: "Q4", body: "Numbers." },
    },
    wrote: (client) => (client as FakeOutlookMailClient).folder("drafts").some((draft) => draft.subject === "Q4"),
    errors: [
      { error: () => new OutlookMailApiError(500, "Outlook broke"), code: "upstream_error" },
      { error: () => new OutlookMailApiError(504, "Slow", { kind: "timeout" }), code: "upstream_timeout" },
    ],
    // The agent names only the message: that it carries an invoice PDF and an inline logo comes from Graph.
    lookup: {
      actionId: "outlook_mail.forward",
      args: { messageId: OUTLOOK_MAIL_DEMO_PROMPT_MESSAGE_ID, to: ["finance@acme.com"] },
      expect: { has_attachments: true, attachment_count: 2, external_recipients: false },
    },
    // Another attachment lands on the message while its forward waits for approval.
    targetChange: {
      actionId: "outlook_mail.forward",
      args: { messageId: OUTLOOK_MAIL_DEMO_PROMPT_MESSAGE_ID, to: ["dan@acme.com"] },
      change: (client) => {
        const message = (client as FakeOutlookMailClient).message(OUTLOOK_MAIL_DEMO_PROMPT_MESSAGE_ID)!;
        message.attachments.push({ ...message.attachments[0], id: "att-added" });
      },
    },
  },
  {
    connectorId: "outlook_calendar",
    connectionKey: "microsoft",
    scopes: {
      partial: [OUTLOOK_CALENDAR_SCOPES.read],
      full: [OUTLOOK_CALENDAR_SCOPES.read, OUTLOOK_CALENDAR_SCOPES.readWrite],
    },
    read: { actionId: "outlook_calendar.list_events", args: {} },
    hidden: {
      actionId: "outlook_calendar.create_event",
      args: { title: "x", start: "2027-01-05T10:00:00Z", end: "2027-01-05T11:00:00Z" },
    },
    write: {
      actionId: "outlook_calendar.update_event",
      args: { eventId: OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID, location: "Room 9" },
    },
    wrote: (client) =>
      (client as FakeOutlookCalendarClient).event(OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID)?.location === "Room 9",
    errors: [
      { error: () => new OutlookCalendarApiError(500, "Outlook broke"), code: "upstream_error" },
      { error: () => new OutlookCalendarApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent names only an event id: that it is a weekly series, and who is on it, come from Graph.
    lookup: {
      actionId: "outlook_calendar.delete_event",
      args: { eventId: OUTLOOK_CALENDAR_DEMO_ONE_ON_ONE_SERIES_IDS[0] },
      // Priya (the organizer) and Dan, both at acme.com.
      expect: {
        is_recurring: true,
        affects_all_occurrences: true,
        attendee_count: 2,
        attendee_domains: ["acme.com"],
        event_has_external_attendees: false,
      },
    },
    // Someone invites an outside guest to the meeting while a change to it waits for approval.
    targetChange: {
      actionId: "outlook_calendar.update_event",
      args: { eventId: OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID, location: "Room 2" },
      change: async (client) => {
        const calendar = client as FakeOutlookCalendarClient;
        const event = calendar.event(OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID)!;
        await calendar.updateEvent({
          eventId: OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID,
          patch: {
            attendees: [
              ...event.attendees.map((attendee) => ({
                emailAddress: { address: attendee.address, ...(attendee.name ? { name: attendee.name } : {}) },
                type: attendee.type,
              })),
              { emailAddress: { address: "alex@partner.example" }, type: "required" as const },
            ],
          },
        });
      },
    },
  },
  {
    connectorId: "slack",
    connectionKey: "slack",
    scopes: { partial: [...SLACK_CONVERSATION_READ_SCOPES], full: Object.values(SLACK_SCOPES) },
    read: { actionId: "slack.list_channels", args: {} },
    hidden: { actionId: "slack.post_message", args: { channel: "#general", text: "Hi" } },
    write: { actionId: "slack.post_message", args: { channel: "#general", text: "Notes are in the wiki." } },
    wrote: (client) =>
      (client as FakeSlackClient).writes.some(
        (write) => write.kind === "post" && write.text === "Notes are in the wiki.",
      ),
    errors: [
      { error: () => new SlackApiError(500, "Slack broke"), code: "upstream_error" },
      { error: () => new SlackApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
      { error: () => new SlackApiError(429, "Slow down", "rate_limited"), code: "upstream_error" },
    ],
    // The agent names the channel in mixed case: its id, its name and that it is shared with another
    // organization (Slack Connect) come from Slack.
    lookup: {
      actionId: "slack.post_message",
      args: { channel: "#ACME-BuildHelper", text: "Spec is pinned." },
      expect: {
        channel_id: SLACK_DEMO_IDS.partners,
        channel_name: "acme-buildhelper",
        is_external: true,
        is_private: false,
        is_dm: false,
      },
    },
    // #general is shared with another organization while a post to it waits for approval.
    targetChange: {
      actionId: "slack.post_message",
      args: { channel: "#general", text: "Later." },
      change: (client) => {
        // The fake has no setter for a channel's Slack Connect status; its channel map is private.
        const channels = (client as unknown as { channels: Map<string, SlackChannel> }).channels;
        channels.get(SLACK_DEMO_IDS.general)!.isExtShared = true;
      },
    },
  },
  {
    connectorId: "notion",
    connectionKey: "notion",
    scopes: { partial: [NOTION_CAPABILITIES.readContent], full: Object.values(NOTION_CAPABILITIES) },
    read: { actionId: "notion.search", args: {} },
    hidden: { actionId: "notion.create_page", args: { parentId: NOTION_DEMO_ENGINEERING_PAGE, title: "Retro" } },
    write: {
      actionId: "notion.append_blocks",
      args: { pageId: NOTION_DEMO_ONCALL_PAGE, content: [{ type: "paragraph", text: "Handover moves to Monday." }] },
    },
    wrote: (client) =>
      (client as FakeNotionClient).pageText(NOTION_DEMO_ONCALL_PAGE).includes("Handover moves to Monday."),
    errors: [
      { error: () => new NotionApiError(500, "Notion broke"), code: "upstream_error" },
      { error: () => new NotionApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent names only the page: that it sits under a page published to the web comes from Notion.
    lookup: {
      actionId: "notion.append_blocks",
      args: {
        pageId: NOTION_DEMO_VENDOR_ONBOARDING_PAGE,
        content: [{ type: "paragraph", text: "Billing contact: ap@acme.com." }],
      },
      expect: {
        page_id: NOTION_DEMO_VENDOR_ONBOARDING_PAGE,
        parent_type: "page",
        ancestor_ids: [NOTION_DEMO_SHARED_WITH_VENDORS_PAGE],
        ancestry_complete: true,
        shared_to_web: true,
        is_top_level: false,
      },
    },
    // Someone publishes the Engineering page (above On-call) while an addition to On-call waits.
    targetChange: {
      actionId: "notion.append_blocks",
      args: { pageId: NOTION_DEMO_ONCALL_PAGE, content: [{ type: "paragraph", text: "Later." }] },
      change: (client) => (client as FakeNotionClient).setPublished(NOTION_DEMO_ENGINEERING_PAGE, true),
    },
  },
  {
    connectorId: "linear",
    connectionKey: "linear",
    scopes: { partial: [LINEAR_SCOPES.read], full: Object.values(LINEAR_SCOPES) },
    read: { actionId: "linear.search_issues", args: {} },
    hidden: { actionId: "linear.comment_issue", args: { issue: "ENG-41", body: "Hi" } },
    write: { actionId: "linear.comment_issue", args: { issue: "ENG-41", body: "Seen it" } },
    wrote: (client) =>
      (client as FakeLinearClient).writes.some((write) => write.kind === "comment" && write.body === "Seen it"),
    errors: [
      { error: () => new LinearApiError(500, "Linear broke"), code: "upstream_error" },
      { error: () => new LinearApiError(504, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent writes the issue and the state in lower case: the team, the state's type and that the
    // issue is the user's own come from Linear.
    lookup: {
      actionId: "linear.update_issue",
      args: { issue: "eng-41", state: "done" },
      expect: { team_key: "ENG", changes_state_to: "completed", closes_issue: true, is_assigned_to_user: true },
    },
    // ENG-40 is moved to the private Security team while a comment on it waits for approval. The call
    // names the issue by id (the fake's seed id for ENG-40, not exported), which survives the move.
    // ENG-40 has only workspace labels: the fake's moveIssue keeps team labels, which the new team lacks.
    targetChange: {
      actionId: "linear.comment_issue",
      args: { issue: "15500000-0000-4000-8000-000000000040", body: "Later" },
      change: (client) => {
        (client as FakeLinearClient).moveIssue("ENG-40", "SEC");
      },
    },
  },
  {
    connectorId: "supabase",
    connectionKey: "supabase",
    scopes: { partial: [SUPABASE_SCOPES.projectsRead], full: Object.values(SUPABASE_SCOPES) },
    read: { actionId: "supabase.list_projects", args: {} },
    hidden: { actionId: "supabase.run_query", args: { project_ref: SUPABASE_DEMO_BRANCH_REF, query: "select 1" } },
    write: {
      actionId: "supabase.run_query",
      args: {
        project_ref: SUPABASE_DEMO_BRANCH_REF,
        query: "insert into public.orders (id, customer_id, total_cents, status) values (9, 1, 100, 'paid')",
      },
    },
    wrote: (client) => (client as FakeSupabaseClient).writes.some((write) => write.query.includes("values (9")),
    errors: [
      { error: () => new SupabaseApiError(500, "Supabase broke"), code: "upstream_error" },
      { error: () => new SupabaseApiError(0, "Slow", "timeout"), code: "upstream_timeout" },
    ],
    // The agent names only a ref: that it is a preview branch comes from Supabase's branch list, and
    // what the SQL does comes from the parser.
    lookup: {
      actionId: "supabase.run_query",
      args: { project_ref: SUPABASE_DEMO_BRANCH_REF, query: "update public.orders set status = 'void'" },
      expect: {
        project_ref: SUPABASE_DEMO_BRANCH_REF,
        is_branch: true,
        statement_types: ["update"],
        updates_without_where: true,
        tables: ["public.orders"],
      },
    },
    // The branch becomes the production one while a query on it waits for approval.
    targetChange: {
      actionId: "supabase.run_query",
      args: { project_ref: SUPABASE_DEMO_BRANCH_REF, query: "update public.orders set status = 'paid' where id = 2" },
      change: (client) => (client as FakeSupabaseClient).setBranchDefault(SUPABASE_DEMO_BRANCH_REF, true),
    },
  },
];

describe.skipIf(!databaseUrl).each(FIXTURES.map((fixture) => [fixture.connectorId, fixture] as const))(
  "connector contract: %s (real database, probed fake client)",
  (_name, fixture) => {
    let prisma: PrismaClient;
    let t: SeededTenant;
    let other: SeededTenant;

    const probe = (connectionId: string, tenantId = t.tenantId) =>
      probes.get(`${fixture.connectorId}|${tenantId}|${connectionId}`) ?? { calls: 0 };
    const callsOn = (connectionId: string) => probe(connectionId).calls;

    async function connect(tenant: SeededTenant, userId: string, scopes: string[]): Promise<string> {
      // One connection of this provider per user at a time, so the call can only run through this one.
      await prisma.connection.deleteMany({
        where: { tenantId: tenant.tenantId, userId, connectorId: fixture.connectionKey },
      });
      const connection = await prisma.connection.create({
        data: {
          tenantId: tenant.tenantId,
          userId,
          connectorId: fixture.connectionKey,
          externalAccountId: `acct-${randomBytes(6).toString("hex")}`,
          externalEmail: `${fixture.connectorId}@acme.example.test`,
          grantedScopes: scopes,
        },
      });
      return connection.id;
    }

    const setCell = (actionId: string, effect: "ALLOW" | "ASK" | "BLOCK", tenant = t) =>
      prisma.$transaction((tx) =>
        saveGridCell(
          tx,
          { tenantId: tenant.tenantId, agentKey: "*", actionId, effect, conditions: [] },
          tenant.userIds.admin,
        ),
      );

    const run = (call: Call, userId = t.userIds.reviewer, tenant = t) =>
      executeAction({ tenantId: tenant.tenantId, agentId: tenant.agentId, userId, ...call }, { log });

    // The failure code of a call: from the outcome when the action itself failed, or from the refusal
    // when the read before it (a lookup) did.
    const failureCode = (call: Call) =>
      run(call).then(
        (outcome) => (outcome.status === "failed" ? outcome.code : `not failed: ${outcome.status}`),
        // A failed lookup is refused as upstream_failed, carrying the mapped failure code.
        (error: unknown) =>
          error instanceof ExecuteActionError
            ? error.code === "upstream_failed"
              ? (error.details as { code: string }).code
              : error.code
            : `unexpected: ${String(error)}`,
      );

    const toolNames = async (userId = t.userIds.reviewer) =>
      (
        await listToolsFor({
          tenantId: t.tenantId,
          agentId: t.agentId,
          userId,
          credential: { kind: "agent_grant", id: "test" },
        })
      ).map((tool) => tool.name);

    beforeAll(async () => {
      ({ prisma } = await import("../prisma"));
      t = await seedTenant(prisma, `contract-${fixture.connectorId}`);
      other = await seedTenant(prisma, `contract-${fixture.connectorId}-other`);
      for (const tenant of [t, other]) {
        // The grid alone decides: seedTenant's allow-everything policy goes.
        await prisma.policy.deleteMany({ where: { tenantId: tenant.tenantId } });
        await prisma.tenant.update({ where: { id: tenant.tenantId }, data: { verifiedDomains: ["acme.com"] } });
        await prisma.$transaction((tx) => seedGridDefaults(tx, tenant.tenantId));
      }
    }, 60_000);

    afterAll(async () => {
      if (prisma) await cleanupTenants(prisma, [t?.tenantId, other?.tenantId].filter(Boolean));
    });

    // tools/list must not depend on what the user has connected so far (MCP clients fetch it once),
    // so a connector this gateway can connect lists every tool its rules allow. One that can't be
    // connected here (in fake mode: all but GitHub) lists only what an ACTIVE connection grants.
    it("lists its tools by its connection's scopes, or all of them when it can be connected here", async () => {
      const manifest = connectorRegistry.connector(fixture.connectorId)?.manifest;
      const connectable = manifest?.connect !== undefined && connectAvailable(manifest.connect.provider);
      const ownTools = (names: string[]) => names.filter((name) => name.startsWith(`${fixture.connectorId}_`));
      await setCell(fixture.hidden.actionId, "ASK");
      await connect(t, t.userIds.reviewer, fixture.scopes.partial);
      const partial = await toolNames();
      expect(partial).toContain(mcpToolName({ id: fixture.read.actionId }));
      if (connectable) expect(partial).toContain(mcpToolName({ id: fixture.hidden.actionId }));
      else expect(partial).not.toContain(mcpToolName({ id: fixture.hidden.actionId }));

      await connect(t, t.userIds.reviewer, fixture.scopes.full);
      expect(await toolNames()).toContain(mcpToolName({ id: fixture.hidden.actionId }));
      // A member with no connection sees all of them, or none.
      const viewer = ownTools(await toolNames(t.userIds.viewer));
      if (connectable) expect(viewer).toEqual(ownTools(await toolNames()));
      else expect(viewer).toEqual([]);
    });

    it("refuses a direct call to a tool hidden for missing scopes, with no provider call", async () => {
      await setCell(fixture.hidden.actionId, "ALLOW");
      const connectionId = await connect(t, t.userIds.reviewer, fixture.scopes.partial);
      const attempt = run(fixture.hidden);
      await expect(attempt).rejects.toBeInstanceOf(ExecuteActionError);
      await expect(attempt).rejects.toMatchObject({
        code: "connection_required",
        details: { reason: "missing_scopes" },
      });
      expect(callsOn(connectionId)).toBe(0);
    });

    it("denies an unconditional Block with zero provider calls, and hides the tool", async () => {
      await setCell(fixture.write.actionId, "BLOCK");
      const connectionId = await connect(t, t.userIds.reviewer, fixture.scopes.full);
      expect(await toolNames()).not.toContain(mcpToolName({ id: fixture.write.actionId }));

      expect(await run(fixture.write)).toMatchObject({ status: "denied", code: "policy_denied" });
      expect(callsOn(connectionId)).toBe(0);
    });

    it("keeps each connection's and each tenant's upstream state apart", async () => {
      await setCell(fixture.write.actionId, "ALLOW");
      await setCell(fixture.write.actionId, "ALLOW", other);
      const mine = await connect(t, t.userIds.reviewer, fixture.scopes.full);
      const colleague = await connect(t, t.userIds.admin, fixture.scopes.full);
      const elsewhere = await connect(other, other.userIds.reviewer, fixture.scopes.full);

      expect(await run(fixture.write)).toMatchObject({ status: "succeeded" });
      expect(fixture.wrote(probe(mine).inner)).toBe(true);

      // The other connections' state is untouched: their fakes see no write.
      for (const [connectionId, tenant, userId] of [
        [colleague, t, t.userIds.admin],
        [elsewhere, other, other.userIds.reviewer],
      ] as const) {
        expect(await run(fixture.read, userId, tenant)).toMatchObject({ status: "succeeded" });
        expect(fixture.wrote(probe(connectionId, tenant.tenantId).inner)).toBe(false);
      }
      // A user of another tenant cannot reach this tenant's connection.
      await expect(run(fixture.read, other.userIds.viewer, other)).rejects.toMatchObject({
        code: "connection_required",
      });
    });

    it("maps its client's errors to failure codes", async () => {
      await setCell(fixture.read.actionId, "ALLOW");
      const connectionId = await connect(t, t.userIds.reviewer, fixture.scopes.full);
      for (const { error, code } of fixture.errors) {
        probes.set(`${fixture.connectorId}|${t.tenantId}|${connectionId}`, {
          ...probe(connectionId),
          failNext: error(),
        });
        expect(await failureCode(fixture.read)).toBe(code);
      }
      probes.set(`${fixture.connectorId}|${t.tenantId}|${connectionId}`, {
        ...probe(connectionId),
        failNext: new Error("not the client's own"),
      });
      expect(await failureCode(fixture.read)).toBe("internal_error");
    });

    it.runIf(fixture.lookup)("decides on facts from a trusted upstream lookup, not the agent's words", async () => {
      const lookup = fixture.lookup!;
      await setCell(lookup.actionId, "ASK");
      const connectionId = await connect(t, t.userIds.reviewer, fixture.scopes.full);
      const outcome = await run(lookup);
      expect(outcome.status).toBe("approval_pending");
      expect(callsOn(connectionId)).toBeGreaterThan(0);
      const call = await prisma.toolCall.findFirstOrThrow({
        where: { tenantId: t.tenantId, actionId: lookup.actionId },
        orderBy: { createdAt: "desc" },
      });
      expect(call.evaluatedPayload).toMatchObject({ derived: lookup.expect });
    });

    it.runIf(fixture.targetChange)(
      "does not run an approved call whose upstream target changed meanwhile",
      async () => {
        const change = fixture.targetChange!;
        await setCell(change.actionId, "ASK");
        const connectionId = await connect(t, t.userIds.reviewer, fixture.scopes.full);
        const outcome = await run(change);
        expect(outcome.status).toBe("approval_pending");
        if (outcome.status !== "approval_pending") return;

        await change.change(probe(connectionId).inner);
        await decide({
          tenantId: t.tenantId,
          approvalId: outcome.approvalId,
          decision: "approved",
          reviewer: { role: MembershipRole.ADMIN, actor: { kind: "session", userId: t.userIds.admin } },
          via: "dashboard",
        });
        expect(
          await executeApprovedCall({ tenantId: t.tenantId, toolCallId: outcome.toolCallId }, { log }),
        ).toMatchObject({
          status: "failed",
          code: "facts_changed",
        });
      },
    );
  },
);

// Calendar's starts_within_hours goes down by one every hour while nothing else changes. Time passing
// alone must not void an approval; a moved event must (covered above).
describe.skipIf(!databaseUrl)("Calendar approvals and time (real database, fake Calendar)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "contract-calendar-time");
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
    await prisma.connection.update({
      where: { id: t.connectionId },
      data: { grantedScopes: [CALENDAR_SCOPES.events] },
    });
  }, 60_000);

  afterAll(async () => {
    if (prisma) await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
  });

  /** Holds an update (Ask by default), then rewinds the call as if `hoursAgo` hours had passed. */
  async function heldUpdate(location: string, hoursAgo: number, factDrift: number) {
    const outcome = await executeAction(
      {
        tenantId: t.tenantId,
        agentId: t.agentId,
        userId: t.userIds.reviewer,
        actionId: "calendar.update_event",
        args: { eventId: CALENDAR_DEMO_BOARD_MEETING_ID, location },
      },
      { log },
    );
    expect(outcome.status).toBe("approval_pending");
    if (outcome.status !== "approval_pending") throw new Error("not held");
    const call = await prisma.toolCall.findUniqueOrThrow({ where: { id: outcome.toolCallId } });
    const payload = call.evaluatedPayload as { derived: { starts_within_hours: number } };
    await prisma.toolCall.update({
      where: { id: call.id },
      data: {
        createdAt: new Date(call.createdAt.getTime() - hoursAgo * 3600_000),
        evaluatedPayload: {
          ...payload,
          derived: { ...payload.derived, starts_within_hours: payload.derived.starts_within_hours + factDrift },
        },
      },
    });
    await decide({
      tenantId: t.tenantId,
      approvalId: outcome.approvalId,
      decision: "approved",
      reviewer: { role: MembershipRole.ADMIN, actor: { kind: "session", userId: t.userIds.admin } },
      via: "dashboard",
    });
    return executeApprovedCall({ tenantId: t.tenantId, toolCallId: outcome.toolCallId }, { log });
  }

  it("runs an approved change held across two hours: the countdown moved by exactly the time that passed", async () => {
    expect(await heldUpdate("Room 5", 2, 2)).toMatchObject({ status: "succeeded" });
  });

  it("NEGATIVE: refuses one whose hours-until-start moved more than the time that passed explains", async () => {
    // Two hours' difference after no time at all: the event itself moved.
    expect(await heldUpdate("Room 6", 0, 2)).toMatchObject({ status: "failed", code: "facts_changed" });
    // Or the other way: it got further away.
    expect(await heldUpdate("Room 7", 2, -1)).toMatchObject({ status: "failed", code: "facts_changed" });
  });
});
