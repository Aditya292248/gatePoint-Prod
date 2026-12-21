// The facts policy sees for HubSpot calls. They come from HubSpot (lookup), not from what the agent
// says: a deal's pipeline and stage are read from the deal, a pipeline or stage named by its label is
// resolved to HubSpot's id, and a contact's domain is read from the contact. Negative cases: a rule
// "only deals in this pipeline" denies a change to a deal in another pipeline, including one the agent
// tries to pass off by naming the allowed pipeline or leaving the pipeline out.
import { evaluatePolicies, toLoadedPolicies, type GridCondition } from "@gatepoint/policy";
import { describe, expect, it } from "vitest";

import { deriveFacts, derivePolicyInputs, presetCondition, runAction, type AnyActionDefinition } from "../types.js";
import { addNote, archiveRecord, createContact, getRecord, searchRecords, updateDeal } from "./actions.js";
import { FakeHubSpotClient } from "./fake.js";
import { demoHubSpot, HUBSPOT_DEMO_IDS, HUBSPOT_DEMO_PIPELINES, HUBSPOT_DEMO_TENANT_DOMAINS } from "./seed.js";

const ctx = (client = new FakeHubSpotClient()) => ({ client, tenantVerifiedDomains: HUBSPOT_DEMO_TENANT_DOMAINS });

const facts = (action: AnyActionDefinition, args: unknown, client?: FakeHubSpotClient) =>
  deriveFacts(action, action.args.parse(args), ctx(client));

describe("record facts", () => {
  it("reads a deal's pipeline and stage from HubSpot", async () => {
    expect(await facts(getRecord, { objectType: "deals", recordId: HUBSPOT_DEMO_IDS.renewalDeal })).toEqual({
      object_type: "deals",
      deal_pipeline: HUBSPOT_DEMO_PIPELINES.renewals,
      deal_stage: "1104424",
      contact_email_domain: "",
      contact_is_external: false,
    });
  });

  it("reads a contact's email domain, and whether it is outside the organization", async () => {
    expect(
      await facts(getRecord, { objectType: "contacts", recordId: HUBSPOT_DEMO_IDS.internalContact }),
    ).toMatchObject({
      object_type: "contacts",
      contact_email_domain: "acme.com",
      contact_is_external: false,
      deal_pipeline: "",
    });
    expect(
      await facts(addNote, { objectType: "contacts", recordId: HUBSPOT_DEMO_IDS.externalContact, body: "x" }),
    ).toMatchObject({ contact_email_domain: "globex.example", contact_is_external: true });
  });

  it("counts a contact without a readable email as outside", async () => {
    const client = new FakeHubSpotClient();
    client.setProperty("contacts", HUBSPOT_DEMO_IDS.internalContact, "email", "");
    expect(
      await facts(archiveRecord, { objectType: "contacts", recordId: HUBSPOT_DEMO_IDS.internalContact }, client),
    ).toMatchObject({ contact_email_domain: "", contact_is_external: true });
  });

  it("a company is never an external contact", async () => {
    expect(await facts(archiveRecord, { objectType: "companies", recordId: HUBSPOT_DEMO_IDS.globex })).toMatchObject({
      object_type: "companies",
      contact_is_external: false,
    });
  });

  it("counts a contact whose stored email is in display-name form as outside, and trims a padded one", async () => {
    const client = new FakeHubSpotClient();
    const contact = { objectType: "contacts", recordId: HUBSPOT_DEMO_IDS.internalContact };
    client.setProperty("contacts", HUBSPOT_DEMO_IDS.internalContact, "email", '"Priya" <priya@acme.com>');
    expect(await facts(getRecord, contact, client)).toMatchObject({
      contact_email_domain: "",
      contact_is_external: true,
    });
    client.setProperty("contacts", HUBSPOT_DEMO_IDS.internalContact, "email", "  Priya@ACME.com ");
    expect(await facts(getRecord, contact, client)).toMatchObject({
      contact_email_domain: "acme.com",
      contact_is_external: false,
    });
  });

  it("refuses a record that does not exist before any rule runs", async () => {
    await expect(facts(getRecord, { objectType: "deals", recordId: "123456" })).rejects.toMatchObject({ status: 404 });
  });

  it.each([getRecord, addNote, archiveRecord, updateDeal, searchRecords])(
    "%s fails closed without lookup",
    (action) => {
      const args = action.args.parse(action.example);
      expect(() => action.derive(args, { tenantVerifiedDomains: HUBSPOT_DEMO_TENANT_DOMAINS })).toThrow(/looked up/);
    },
  );
});

describe("search facts", () => {
  it("resolves a pipeline label to its id", async () => {
    expect(await facts(searchRecords, { objectType: "deals", pipeline: "renewals" })).toEqual({
      object_type: "deals",
      deal_pipeline: HUBSPOT_DEMO_PIPELINES.renewals,
    });
  });

  it("an unscoped search has an empty pipeline", async () => {
    expect(await facts(searchRecords, { objectType: "companies" })).toEqual({
      object_type: "companies",
      deal_pipeline: "",
    });
  });

  it("refuses a pipeline for anything but deals, and an unknown pipeline", async () => {
    expect(searchRecords.args.safeParse({ objectType: "contacts", pipeline: "default" }).success).toBe(false);
    await expect(facts(searchRecords, { objectType: "deals", pipeline: "Secret" })).rejects.toThrow(
      "Unknown deal pipeline",
    );
  });

  it("refuses an archived pipeline by its label", async () => {
    const seed = demoHubSpot();
    for (const pipeline of seed.pipelines)
      if (pipeline.id === HUBSPOT_DEMO_PIPELINES.renewals) pipeline.archived = true;
    await expect(
      facts(searchRecords, { objectType: "deals", pipeline: "Renewals" }, new FakeHubSpotClient(seed)),
    ).rejects.toThrow("Unknown deal pipeline");
  });

  it.todo(
    'a Block rule on a pipeline also covers an unscoped deals search - deal_pipeline is "" there and not ' +
      "declared emptyMeansAll, so a search of every pipeline (which returns that pipeline's deals) passes it",
  );
});

describe("arguments", () => {
  it.each(["1/../2", "abc", "-1", "", "1 ", "１２"])("refuses %j as a record id", (recordId) => {
    expect(getRecord.args.safeParse({ objectType: "deals", recordId }).success).toBe(false);
  });

  it("refuses an object type it has no rules for, and a page cursor that is not HubSpot's", () => {
    expect(getRecord.args.safeParse({ objectType: "tickets", recordId: "1" }).success).toBe(false);
    expect(searchRecords.args.safeParse({ objectType: "deals", after: "1 OR 2" }).success).toBe(false);
  });
});

describe("create_contact facts", () => {
  it.each([
    ["sam@globex.example", "globex.example", true],
    ["Dan@ACME.com", "acme.com", false],
    ["dan+crm@acme.com", "acme.com", false],
    [" dan@acme.com ", "acme.com", false],
    ["dan@sales.acme.com", "sales.acme.com", true],
    ["dan@acme.com.evil.io", "acme.com.evil.io", true],
  ])("%s is at %s (external: %s)", async (email, domain, external) => {
    expect(await facts(createContact, { email })).toEqual({
      object_type: "contacts",
      contact_email_domain: domain,
      contact_is_external: external,
    });
  });

  it("refuses anything but one plain address", () => {
    for (const email of ["Dan <dan@acme.com>", "dan", "a@acme.com, b@acme.com", ""]) {
      expect(createContact.args.safeParse({ email }).success, email).toBe(false);
    }
  });
});

describe("update_deal facts", () => {
  it("a stage change by label keeps the pipeline and resolves the stage id", async () => {
    const { facts: derived, target } = await derivePolicyInputs(
      updateDeal,
      updateDeal.args.parse({ dealId: HUBSPOT_DEMO_IDS.salesDeal, stage: "contract SENT" }),
      ctx(),
    );
    expect(derived).toMatchObject({
      deal_pipeline: "default",
      deal_stage: "presentationscheduled",
      new_deal_pipeline: "default",
      new_deal_stage: "contractsent",
      moves_pipeline: false,
      closes_deal: false,
      changes_amount: false,
    });
    expect(target).toEqual({ dealId: HUBSPOT_DEMO_IDS.salesDeal, stage: "contractsent" });
  });

  it("closing a deal says so; a deal already won does not close again", async () => {
    expect(await facts(updateDeal, { dealId: HUBSPOT_DEMO_IDS.salesDeal, stage: "closedwon" })).toMatchObject({
      closes_deal: true,
    });
    expect(await facts(updateDeal, { dealId: HUBSPOT_DEMO_IDS.wonDeal, stage: "Closed won", amount: 1 })).toMatchObject(
      { closes_deal: false, changes_amount: true },
    );
  });

  it("moving pipelines reads both, and targets the ids HubSpot uses", async () => {
    const { facts: derived, target } = await derivePolicyInputs(
      updateDeal,
      updateDeal.args.parse({ dealId: HUBSPOT_DEMO_IDS.salesDeal, pipeline: "Renewals", stage: "Renewal due" }),
      ctx(),
    );
    expect(derived).toMatchObject({
      deal_pipeline: "default",
      new_deal_pipeline: HUBSPOT_DEMO_PIPELINES.renewals,
      new_deal_stage: "1104424",
      moves_pipeline: true,
    });
    expect(target).toEqual({ dealId: HUBSPOT_DEMO_IDS.salesDeal, pipeline: "1104423", stage: "1104424" });
  });

  it("refuses a stage of another pipeline, an unknown stage, and a move without a stage", async () => {
    await expect(facts(updateDeal, { dealId: HUBSPOT_DEMO_IDS.salesDeal, stage: "Renewed" })).rejects.toThrow(
      "Unknown stage for this pipeline",
    );
    await expect(facts(updateDeal, { dealId: HUBSPOT_DEMO_IDS.salesDeal, stage: "won-ish" })).rejects.toThrow(
      "Unknown stage",
    );
    expect(updateDeal.args.safeParse({ dealId: "9001", pipeline: "default" }).success).toBe(false);
    expect(updateDeal.args.safeParse({ dealId: "9001" }).success).toBe(false);
  });

  it("refuses a stage change on a deal whose pipeline HubSpot no longer lists, and denies it under only-pipelines", async () => {
    const seed = demoHubSpot();
    seed.pipelines = seed.pipelines.filter((pipeline) => pipeline.id !== HUBSPOT_DEMO_PIPELINES.renewals);
    const client = new FakeHubSpotClient(seed);
    await expect(facts(updateDeal, { dealId: HUBSPOT_DEMO_IDS.renewalDeal, stage: "Renewed" }, client)).rejects.toThrow(
      "Unknown deal pipeline",
    );
    client.setProperty("deals", HUBSPOT_DEMO_IDS.salesDeal, "pipeline", "");
    const derived = await facts(updateDeal, { dealId: HUBSPOT_DEMO_IDS.salesDeal, amount: 1 }, client);
    expect(derived).toMatchObject({ deal_pipeline: "", moves_pipeline: false });
    const onlySales = presetCondition(updateDeal, "only_pipelines", { values: ["default"] });
    expect(decide(updateDeal.id, onlySales, derived)).toBe("deny");
  });

  it("execute writes the target policy decided on, and refuses to run without one", async () => {
    const client = new FakeHubSpotClient();
    const { result } = await runAction(updateDeal, ctx(client), {
      dealId: HUBSPOT_DEMO_IDS.salesDeal,
      pipeline: "renewals",
      stage: "renewed",
      amount: null,
    });
    expect(result).toEqual({
      id: "9001",
      pipeline: "1104423",
      stage: "1104425",
      changed: ["pipeline", "stage", "amount"],
    });
    expect(client.record("deals", HUBSPOT_DEMO_IDS.salesDeal)?.properties).toMatchObject({
      pipeline: "1104423",
      dealstage: "1104425",
      amount: null,
    });
    await expect(
      updateDeal.execute(ctx(client), updateDeal.args.parse({ dealId: HUBSPOT_DEMO_IDS.salesDeal, stage: "Renewed" })),
    ).rejects.toThrow(/target/);
  });
});

// One grid row compiled the way the gateway compiles a grid cell (default allow, the row as a request
// rule), evaluated by the policy engine.
function decide(toolId: string, row: GridCondition, derived: Record<string, unknown>) {
  const effects = { ALLOW: "allow", ASK: "require_approval", BLOCK: "deny" } as const;
  const match = Array.isArray(row.value)
    ? { jsonpath: `$.${row.field}`, operator: row.operator, values: row.value }
    : { jsonpath: `$.${row.field}`, operator: row.operator, value: row.value };
  const policies = toLoadedPolicies([
    {
      id: "p",
      tenantId: "tenant-1",
      agentId: null,
      toolId,
      version: 1,
      policyIdentifier: "p",
      name: "p",
      policyJson: {
        policy_id: `grid:*:${toolId}`,
        schema_version: "2024-05-01",
        name: "grid",
        scope: { tenant_id: "tenant-1", tool_id: toolId },
        default_effect: "allow",
        rules: [{ id: "condition-1", phase: "request", match: [match], effect: effects[row.effect] }],
      },
    },
  ]);
  return evaluatePolicies(policies, {
    tenantId: "tenant-1",
    agentId: "agent-1",
    toolId,
    phase: "request",
    payload: { derived },
  }).decision.effect;
}

describe("policy on the derived facts", () => {
  const onlySales = presetCondition(updateDeal, "only_pipelines", { values: ["default"] });
  const neverMove = presetCondition(updateDeal, "never_move_pipeline");

  it("denies updating a deal outside the allowed pipeline", async () => {
    const derived = await facts(updateDeal, { dealId: HUBSPOT_DEMO_IDS.renewalDeal, stage: "Renewed" });
    expect(derived.deal_pipeline).toBe(HUBSPOT_DEMO_PIPELINES.renewals);
    expect(decide(updateDeal.id, onlySales, derived)).toBe("deny");
  });

  it("allows the same change to a deal in the allowed pipeline", async () => {
    const derived = await facts(updateDeal, { dealId: HUBSPOT_DEMO_IDS.salesDeal, stage: "contractsent" });
    expect(decide(updateDeal.id, onlySales, derived)).toBe("allow");
  });

  it("denies it however the agent names things: a move into the allowed pipeline still starts outside it", async () => {
    const derived = await facts(updateDeal, {
      dealId: HUBSPOT_DEMO_IDS.renewalDeal,
      pipeline: "Sales Pipeline",
      stage: "Contract sent",
    });
    expect(derived).toMatchObject({ deal_pipeline: HUBSPOT_DEMO_PIPELINES.renewals, new_deal_pipeline: "default" });
    expect(decide(updateDeal.id, onlySales, derived)).toBe("deny");
  });

  it("never-move denies a move out of the allowed pipeline, which only-pipelines alone lets through", async () => {
    const derived = await facts(updateDeal, {
      dealId: HUBSPOT_DEMO_IDS.salesDeal,
      pipeline: HUBSPOT_DEMO_PIPELINES.renewals,
      stage: "1104424",
    });
    expect(decide(updateDeal.id, onlySales, derived)).toBe("allow");
    expect(decide(updateDeal.id, neverMove, derived)).toBe("deny");
  });

  it("a pipeline id typed in another case still matches", async () => {
    const row = presetCondition(updateDeal, "only_pipelines", { values: ["DEFAULT"] });
    expect(row.value).toEqual(["default"]);
    const derived = await facts(updateDeal, { dealId: HUBSPOT_DEMO_IDS.renewalDeal, amount: 5 });
    expect(decide(updateDeal.id, row, derived)).toBe("deny");
  });

  it("only-these-record-types blocks deals when only contacts are allowed", async () => {
    const row = presetCondition(getRecord, "only_object_types", { values: ["contacts"] });
    const deal = await facts(getRecord, { objectType: "deals", recordId: HUBSPOT_DEMO_IDS.salesDeal });
    const contact = await facts(getRecord, { objectType: "contacts", recordId: HUBSPOT_DEMO_IDS.internalContact });
    expect(decide(getRecord.id, row, deal)).toBe("deny");
    expect(decide(getRecord.id, row, contact)).toBe("allow");
  });

  it("asks before creating a contact outside the organization", async () => {
    const row: GridCondition = { field: "derived.contact_is_external", operator: "equals", value: true, effect: "ASK" };
    expect(decide(createContact.id, row, await facts(createContact, { email: "sam@globex.example" }))).toBe(
      "require_approval",
    );
    expect(decide(createContact.id, row, await facts(createContact, { email: "dan@acme.com" }))).toBe("allow");
  });
});
