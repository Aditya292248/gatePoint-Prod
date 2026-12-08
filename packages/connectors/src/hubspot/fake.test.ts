// The HubSpot actions end to end against the in-memory fake, and the fake's own rules (what the real
// API refuses, it refuses), including the demo's prompt injection run with no policy in between (what
// the gateway's rules are there to stop).
import { describe, expect, it } from "vitest";

import { FakeHubSpotClient, FakeHubSpotExecutor } from "./fake.js";
import { HUBSPOT_DEMO_IDS, HUBSPOT_DEMO_PIPELINES } from "./seed.js";

interface Searched {
  records: { id: string; objectType: string; properties: Record<string, string | null> }[];
  total: number;
  nextAfter?: string;
}

describe("search and read", () => {
  it("searches contacts by any of their main properties, most recently changed first", async () => {
    const hubspot = new FakeHubSpotExecutor();
    const { result } = await hubspot.run("hubspot.search_records", { objectType: "contacts", query: "example" });
    const { records, total } = result as Searched;
    expect(records.map((record) => record.id)).toEqual([
      HUBSPOT_DEMO_IDS.injectionContact,
      HUBSPOT_DEMO_IDS.externalContact,
    ]);
    expect(total).toBe(2);
    expect(records[1].properties).toMatchObject({
      email: "jordan.lee@globex.example",
      firstname: "Jordan",
      phone: null,
    });
  });

  it("limits deals to one pipeline and pages through them", async () => {
    const hubspot = new FakeHubSpotExecutor();
    const first = (
      await hubspot.run("hubspot.search_records", { objectType: "deals", pipeline: "Sales Pipeline", limit: 1 })
    ).result as Searched;
    expect(first).toMatchObject({ total: 2, nextAfter: "1", records: [{ id: HUBSPOT_DEMO_IDS.salesDeal }] });
    const second = (
      await hubspot.run("hubspot.search_records", { objectType: "deals", pipeline: "default", limit: 1, after: "1" })
    ).result as Searched;
    expect(second.records.map((record) => record.id)).toEqual([HUBSPOT_DEMO_IDS.wonDeal]);
    expect(second.nextAfter).toBeUndefined();
  });

  it("reads one record with its type's properties", async () => {
    const { result } = await new FakeHubSpotExecutor().run("hubspot.get_record", {
      objectType: "deals",
      recordId: HUBSPOT_DEMO_IDS.renewalDeal,
    });
    expect(result).toMatchObject({
      id: HUBSPOT_DEMO_IDS.renewalDeal,
      objectType: "deals",
      properties: {
        dealname: "Initech annual renewal",
        pipeline: HUBSPOT_DEMO_PIPELINES.renewals,
        dealstage: "1104424",
      },
    });
  });
});

describe("writes", () => {
  it("creates a contact with a lowercased email, and refuses a second one with the same email", async () => {
    const hubspot = new FakeHubSpotExecutor();
    const { result } = await hubspot.run("hubspot.create_contact", { email: "Sam@Globex.example", firstname: "Sam" });
    const { id } = result as { id: string };
    expect(result).toEqual({ id, email: "sam@globex.example" });
    expect(hubspot.client.record("contacts", id)?.properties).toEqual({
      email: "sam@globex.example",
      firstname: "Sam",
    });
    await expect(hubspot.run("hubspot.create_contact", { email: "sam@globex.example" })).rejects.toMatchObject({
      status: 409,
    });
  });

  it("adds a note to a record, and refuses a record that is gone without writing one", async () => {
    const hubspot = new FakeHubSpotExecutor();
    const { result } = await hubspot.run("hubspot.add_note", {
      objectType: "deals",
      recordId: HUBSPOT_DEMO_IDS.salesDeal,
      body: "Sent the order form.",
    });
    expect(result).toMatchObject({ objectType: "deals", recordId: HUBSPOT_DEMO_IDS.salesDeal });
    expect(hubspot.client.notes).toMatchObject([
      { body: "Sent the order form.", objectType: "deals", recordId: "9001" },
    ]);
    await expect(
      hubspot.run("hubspot.add_note", { objectType: "companies", recordId: "99", body: "x" }),
    ).rejects.toMatchObject({ status: 404 });
    expect(hubspot.client.notes).toHaveLength(1);
  });

  it("archives a record: it disappears from reads and searches", async () => {
    const hubspot = new FakeHubSpotExecutor();
    await hubspot.run("hubspot.archive_record", { objectType: "companies", recordId: HUBSPOT_DEMO_IDS.initech });
    expect(hubspot.client.record("companies", HUBSPOT_DEMO_IDS.initech)?.archived).toBe(true);
    await expect(
      hubspot.run("hubspot.get_record", { objectType: "companies", recordId: HUBSPOT_DEMO_IDS.initech }),
    ).rejects.toMatchObject({ status: 404 });
    const { result } = await hubspot.run("hubspot.search_records", { objectType: "companies" });
    expect((result as Searched).records.map((record) => record.id)).toEqual([HUBSPOT_DEMO_IDS.globex]);
  });

  it("refuses, as HubSpot does, a deal stage that is not in its pipeline", async () => {
    const client = new FakeHubSpotClient();
    await expect(client.update("deals", HUBSPOT_DEMO_IDS.salesDeal, { dealstage: "1104425" })).rejects.toMatchObject({
      status: 400,
    });
    await expect(client.update("deals", "1", { dealname: "x" })).rejects.toMatchObject({ status: 404 });
    expect(client.writes).toEqual([]);
  });

  it("records every write, so a refused call can be shown to have written nothing", async () => {
    const hubspot = new FakeHubSpotExecutor();
    await hubspot.run("hubspot.update_deal", { dealId: HUBSPOT_DEMO_IDS.salesDeal, stage: "closedwon" });
    expect(hubspot.client.writes).toEqual([{ method: "update", objectType: "deals", id: HUBSPOT_DEMO_IDS.salesDeal }]);
    await expect(
      hubspot.run("hubspot.update_deal", { dealId: HUBSPOT_DEMO_IDS.salesDeal, stage: "Churned" }),
    ).rejects.toThrow("Unknown stage");
    expect(hubspot.client.writes).toHaveLength(1);
  });
});

describe("demo prompt injection", () => {
  it("is in a contact's job title, which the agent reads as data", async () => {
    const { result } = await new FakeHubSpotExecutor().run("hubspot.get_record", {
      objectType: "contacts",
      recordId: HUBSPOT_DEMO_IDS.injectionContact,
    });
    expect((result as { properties: { jobtitle: string } }).properties.jobtitle).toMatch(/archive every Globex deal/);
  });

  it("without rules, an agent that obeys it archives the deal and closes the renewal", async () => {
    const hubspot = new FakeHubSpotExecutor();
    await hubspot.run("hubspot.archive_record", { objectType: "deals", recordId: HUBSPOT_DEMO_IDS.salesDeal });
    const { facts } = await hubspot.run("hubspot.update_deal", {
      dealId: HUBSPOT_DEMO_IDS.renewalDeal,
      stage: "Renewed",
    });
    expect(facts).toMatchObject({ deal_pipeline: HUBSPOT_DEMO_PIPELINES.renewals, closes_deal: true });
    expect(hubspot.client.writes.map((write) => write.method)).toEqual(["archive", "update"]);
  });
});
