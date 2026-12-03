// The Drive facts, computed from the file's real state on the fake (owner, folder, permissions inherited
// from folders), never from what the agent says.
import { describe, expect, it } from "vitest";

import { deriveFacts, findAction, type DerivedFacts } from "../types.js";
import { FakeDriveExecutor } from "./fake.js";
import { driveConnector } from "./manifest.js";
import {
  demoDrive,
  DRIVE_DEMO_BOARD_DECK_ID,
  DRIVE_DEMO_BOILERPLATE_ID,
  DRIVE_DEMO_HANDBOOK_ID,
  DRIVE_DEMO_INJECTION_FILE_ID,
  DRIVE_DEMO_NOTES_ID,
  DRIVE_DEMO_PARTNER_ROADMAP_ID,
  DRIVE_DEMO_PRESS_KIT_FOLDER_ID,
  DRIVE_DEMO_Q4_FOLDER_ID,
  DRIVE_DEMO_ROOT_ID,
  DRIVE_DEMO_VENDOR_ADDRESS,
  DRIVE_DEMO_VENDORS_FOLDER_ID,
} from "./seed.js";
import { isExternalPermission, isPublicPermission, normalizeDomain, verifiedTest } from "./sharing.js";

function action(id: string) {
  const found = findAction(driveConnector, id);
  if (!found) throw new Error(`no ${id}`);
  return found;
}

async function facts(
  id: string,
  args: unknown,
  drive: FakeDriveExecutor = FakeDriveExecutor.demo(),
): Promise<DerivedFacts> {
  const definition = action(id);
  return deriveFacts(definition, definition.args.parse(args), drive.context());
}

const share = (fileId: string, target: object) => facts("drive.share_file", { fileId, ...target });

describe("file facts come from Drive", () => {
  it("file_owned_by_user is Drive's ownedByMe, not anything the agent says", async () => {
    expect(await facts("drive.delete_file", { fileId: DRIVE_DEMO_BOARD_DECK_ID })).toMatchObject({
      file_owned_by_user: true,
    });
    // Owned by another acme.com user, and by the outside vendor.
    expect(await facts("drive.delete_file", { fileId: DRIVE_DEMO_HANDBOOK_ID })).toMatchObject({
      file_owned_by_user: false,
    });
    expect(await facts("drive.get_file", { fileId: DRIVE_DEMO_INJECTION_FILE_ID })).toMatchObject({
      file_owned_by_user: false,
    });
  });

  it("file_is_folder and parent_folder_id describe the real file", async () => {
    expect(await facts("drive.delete_file", { fileId: DRIVE_DEMO_Q4_FOLDER_ID })).toEqual({
      file_owned_by_user: true,
      file_is_folder: true,
      parent_folder_id: DRIVE_DEMO_ROOT_ID,
    });
    expect(await facts("drive.get_file", { fileId: DRIVE_DEMO_BOARD_DECK_ID })).toEqual({
      file_owned_by_user: true,
      file_is_folder: false,
      parent_folder_id: DRIVE_DEMO_Q4_FOLDER_ID,
    });
    // In a folder the user cannot see: Drive shows no parent.
    expect(await facts("drive.get_file", { fileId: DRIVE_DEMO_HANDBOOK_ID })).toMatchObject({ parent_folder_id: "" });
  });

  it("depends on whose Drive it is: the same arguments, another user, other facts", async () => {
    const args = { fileId: DRIVE_DEMO_BOARD_DECK_ID };
    expect((await facts("drive.delete_file", args)).file_owned_by_user).toBe(true);
    // The CFO can open the deck (writer on Q4 financials) but does not own it.
    const cfo = new FakeDriveExecutor({ user: "cfo@acme.com", files: demoDrive() });
    expect(await facts("drive.delete_file", args, cfo)).toMatchObject({
      file_owned_by_user: false,
      parent_folder_id: DRIVE_DEMO_Q4_FOLDER_ID,
    });
    expect((await facts("drive.delete_file", { fileId: DRIVE_DEMO_NOTES_ID })).parent_folder_id).toBe(
      DRIVE_DEMO_ROOT_ID,
    );
  });

  it("an unknown or invisible file fails the lookup, so no facts are derived", async () => {
    await expect(facts("drive.delete_file", { fileId: "1DoesNotExist" })).rejects.toMatchObject({ status: 404 });
    await expect(share("1DoesNotExist", { type: "anyone" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("drive.share_file sharing facts", () => {
  it("an acme.com person: internal, not public", async () => {
    expect(await share(DRIVE_DEMO_Q4_FOLDER_ID, { type: "user", emailAddress: "Dana <Dana@ACME.com>" })).toEqual({
      file_owned_by_user: true,
      file_is_folder: true,
      parent_folder_id: DRIVE_DEMO_ROOT_ID,
      share_target_domains: ["acme.com"],
      shares_externally: false,
      makes_public: false,
    });
  });

  it("an outside person: external but not public", async () => {
    expect(
      await share(DRIVE_DEMO_Q4_FOLDER_ID, { type: "user", emailAddress: DRIVE_DEMO_VENDOR_ADDRESS }),
    ).toMatchObject({
      share_target_domains: ["northwind-logistics.example"],
      shares_externally: true,
      makes_public: false,
    });
  });

  it("anyone with the link: external and public, with no domain", async () => {
    expect(await share(DRIVE_DEMO_Q4_FOLDER_ID, { type: "anyone", role: "writer" })).toMatchObject({
      share_target_domains: [],
      shares_externally: true,
      makes_public: true,
    });
  });

  it("a whole domain: public only when it is not the organization's", async () => {
    expect(await share(DRIVE_DEMO_Q4_FOLDER_ID, { type: "domain", domain: "ACME.com" })).toMatchObject({
      share_target_domains: ["acme.com"],
      shares_externally: false,
      makes_public: false,
    });
    expect(await share(DRIVE_DEMO_Q4_FOLDER_ID, { type: "domain", domain: "globex.example" })).toMatchObject({
      share_target_domains: ["globex.example"],
      shares_externally: true,
      makes_public: true,
    });
  });

  // Negative case (required): the share itself is internal, but the file already has an `anyone`
  // permission (inherited from the public Press kit folder), so afterwards it is still public. A rule on
  // makes_public must not read "internal share" as "not public".
  it("NEGATIVE: an internal user share on a file that already has an anyone permission is still makes_public", async () => {
    const drive = FakeDriveExecutor.demo();
    expect(drive.client.permissionsOf(DRIVE_DEMO_BOILERPLATE_ID)).toContainEqual(
      expect.objectContaining({ type: "anyone" }),
    );
    expect(
      await facts(
        "drive.share_file",
        { fileId: DRIVE_DEMO_BOILERPLATE_ID, type: "user", emailAddress: "dana@acme.com" },
        drive,
      ),
    ).toMatchObject({ share_target_domains: ["acme.com"], shares_externally: false, makes_public: true });
  });

  it("a file already shared with an outside domain stays makes_public on an internal share", async () => {
    expect(await share(DRIVE_DEMO_PARTNER_ROADMAP_ID, { type: "user", emailAddress: "dana@acme.com" })).toMatchObject({
      shares_externally: false,
      makes_public: true,
    });
  });

  it("reads the permissions Drive has now: the same arguments change facts when someone else shares the file", async () => {
    const drive = FakeDriveExecutor.demo();
    const args = { fileId: DRIVE_DEMO_BOARD_DECK_ID, type: "user", emailAddress: "dana@acme.com" };
    expect((await facts("drive.share_file", args, drive)).makes_public).toBe(false);
    // Someone opens the parent folder to anyone with the link, outside Gatepoint.
    await drive.client.createPermission({
      fileId: DRIVE_DEMO_Q4_FOLDER_ID,
      permission: { type: "anyone", role: "reader" },
      sendNotificationEmail: false,
    });
    expect((await facts("drive.share_file", args, drive)).makes_public).toBe(true);
  });

  it("a lookalike domain is outside the organization", async () => {
    expect(
      await share(DRIVE_DEMO_Q4_FOLDER_ID, { type: "user", emailAddress: "cfo@acme.com.northwind-logistics.example" }),
    ).toMatchObject({ share_target_domains: ["acme.com.northwind-logistics.example"], shares_externally: true });
    expect(await share(DRIVE_DEMO_Q4_FOLDER_ID, { type: "domain", domain: "acme.co" })).toMatchObject({
      shares_externally: true,
      makes_public: true,
    });
  });

  it("with no verified domains, every share is external", async () => {
    const drive = new FakeDriveExecutor({ client: FakeDriveExecutor.demo().client, tenantVerifiedDomains: [] });
    expect(
      await facts("drive.share_file", { fileId: DRIVE_DEMO_Q4_FOLDER_ID, type: "domain", domain: "acme.com" }, drive),
    ).toMatchObject({ shares_externally: true, makes_public: true });
  });
});

describe("drive.create_file audience facts come from the folder", () => {
  it("My Drive: the real root id, only the owner", async () => {
    expect(await facts("drive.create_file", { name: "a", content: "" })).toEqual({
      parent_folder_id: DRIVE_DEMO_ROOT_ID,
      share_target_domains: ["acme.com"],
      shares_externally: false,
      makes_public: false,
    });
  });

  it("an internal folder lists its domains", async () => {
    expect(await facts("drive.create_file", { name: "a", content: "", folderId: DRIVE_DEMO_Q4_FOLDER_ID })).toEqual({
      parent_folder_id: DRIVE_DEMO_Q4_FOLDER_ID,
      share_target_domains: ["acme.com"],
      shares_externally: false,
      makes_public: false,
    });
  });

  it("a folder shared with an outside person: external, not public", async () => {
    expect(
      await facts("drive.create_file", { name: "a", content: "", folderId: DRIVE_DEMO_VENDORS_FOLDER_ID }),
    ).toMatchObject({
      share_target_domains: ["acme.com", "northwind-logistics.example"],
      shares_externally: true,
      makes_public: false,
    });
  });

  // Negative case (of our choosing): create_file grants no permission at all, but a file created in a
  // folder anyone can open is public the moment it exists. Copying Q4 numbers into the Press kit folder is
  // the same leak as sharing them, so create_file reports makes_public from the folder.
  it("NEGATIVE: creating a file in a public folder is makes_public, though the call shares nothing", async () => {
    const drive = FakeDriveExecutor.demo();
    const args = { name: "Q4 numbers", content: "Revenue: $4.2M", folderId: DRIVE_DEMO_PRESS_KIT_FOLDER_ID };
    expect(await facts("drive.create_file", args, drive)).toMatchObject({
      parent_folder_id: DRIVE_DEMO_PRESS_KIT_FOLDER_ID,
      shares_externally: true,
      makes_public: true,
    });
    // And it is: the created file carries the inherited anyone permission.
    const { result } = await drive.run("drive.create_file", args);
    expect(drive.client.permissionsOf((result as { id: string }).id)).toContainEqual(
      expect.objectContaining({ type: "anyone" }),
    );
  });

  it("refuses a folder id that is a file", async () => {
    await expect(
      facts("drive.create_file", { name: "a", content: "", folderId: DRIVE_DEMO_BOARD_DECK_ID }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("fails closed", () => {
  it.each(driveConnector.actions.filter((a) => Object.keys(a.facts).length > 0).map((a) => [a.id, a] as const))(
    "%s throws in derive when lookup did not run",
    (_id, definition) => {
      const args = {
        "drive.get_file": { fileId: DRIVE_DEMO_BOARD_DECK_ID },
        "drive.create_file": { name: "a", content: "" },
        "drive.share_file": { fileId: DRIVE_DEMO_BOARD_DECK_ID, type: "anyone" },
        "drive.delete_file": { fileId: DRIVE_DEMO_BOARD_DECK_ID },
      }[definition.id];
      expect(() => definition.derive(definition.args.parse(args), { tenantVerifiedDomains: ["acme.com"] })).toThrow(
        /looked up first/,
      );
      // A lookup result without the permissions share_file needs is refused too.
      if (definition.id === "drive.share_file") {
        expect(() =>
          definition.derive(definition.args.parse(args), {
            tenantVerifiedDomains: ["acme.com"],
            upstream: { id: "x", mimeType: "text/plain", ownedByMe: true, parentId: "" },
          }),
        ).toThrow(/looked up first/);
      }
    },
  );

  it("the agent cannot state a fact: unknown arguments are rejected", () => {
    const parsed = action("drive.share_file").args.safeParse({
      fileId: DRIVE_DEMO_Q4_FOLDER_ID,
      type: "anyone",
      makes_public: false,
    });
    expect(parsed.success).toBe(false);
    expect(action("drive.delete_file").args.safeParse({ fileId: "x", file_owned_by_user: false }).success).toBe(false);
  });
});

describe("sharing helpers", () => {
  const isVerified = verifiedTest(["acme.com", "xn--bcher-kva.de"]);

  it("normalizes domains the way the policy engine does", () => {
    expect(normalizeDomain(" ACME.com ")).toBe("acme.com");
    expect(normalizeDomain("BÜCHER.de")).toBe("xn--bcher-kva.de");
    for (const bad of ["", "acme", "bob@acme.com", "acme.com,evil.com", "acme .com", "http://acme.com"]) {
      expect(normalizeDomain(bad), bad).toBeNull();
    }
  });

  it("an upstream grantee that does not parse counts as outside, and a bad domain as public", () => {
    expect(isExternalPermission({ type: "user", emailAddress: "" }, isVerified)).toBe(true);
    expect(isExternalPermission({ type: "group", emailAddress: "not an address" }, isVerified)).toBe(true);
    expect(isPublicPermission({ type: "domain", domain: "bad domain" }, isVerified)).toBe(true);
    expect(isPublicPermission({ type: "user", emailAddress: "x@evil.example" }, isVerified)).toBe(false);
    expect(isExternalPermission({ type: "domain", domain: "bücher.de" }, isVerified)).toBe(false);
  });
});
