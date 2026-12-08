// An in-memory HubSpot CRM that behaves like the real API for what the actions use: search over the
// main properties with EQ filters and paging, records that 404 once archived, a unique email per
// contact, deal pipelines and stages that must exist, and notes associated with a record. Every write is
// recorded, so tests can tell that a blocked call wrote nothing.
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import {
  HubSpotApiError,
  type HubSpotClient,
  type HubSpotNoteInput,
  type HubSpotObjectType,
  type HubSpotPipeline,
  type HubSpotPropertyValue,
  type HubSpotRecord,
  type HubSpotSearchParams,
  type HubSpotSearchResult,
} from "./client.js";
import { hubspotConnector } from "./manifest.js";
import { demoHubSpot, HUBSPOT_DEMO_TENANT_DOMAINS, type HubSpotSeed } from "./seed.js";

const SEED_TIME = "2026-12-01T00:00:00.000Z";

export interface FakeHubSpotWrite {
  method: "create" | "update" | "archive" | "note";
  objectType: HubSpotObjectType | "notes";
  id: string;
}

export interface FakeHubSpotNote {
  id: string;
  body: string;
  timestamp: string;
  objectType: HubSpotObjectType;
  recordId: string;
}

const copy = <T>(value: T): T => structuredClone(value);

export class FakeHubSpotClient implements HubSpotClient {
  readonly writes: FakeHubSpotWrite[] = [];
  readonly notes: FakeHubSpotNote[] = [];
  private readonly records: Record<HubSpotObjectType, Map<string, HubSpotRecord>> = {
    contacts: new Map(),
    companies: new Map(),
    deals: new Map(),
  };
  private pipelines: HubSpotPipeline[] = [];
  private nextId = 20_000;

  constructor(seed: HubSpotSeed = demoHubSpot()) {
    this.pipelines = copy(seed.pipelines);
    for (const [objectType, records] of Object.entries(seed.records) as [
      HubSpotObjectType,
      HubSpotSeed["records"]["contacts"],
    ][]) {
      for (const record of records) {
        const at = record.updatedAt ?? SEED_TIME;
        this.records[objectType].set(record.id, {
          id: record.id,
          properties: { ...record.properties },
          createdAt: at,
          updatedAt: at,
          archived: false,
        });
      }
    }
  }

  // A record as stored now (archived ones included), for tests.
  record(objectType: HubSpotObjectType, id: string): HubSpotRecord | undefined {
    const record = this.records[objectType].get(id);
    return record ? copy(record) : undefined;
  }

  // Changes a record upstream without recording a write: someone else editing the CRM.
  setProperty(objectType: HubSpotObjectType, id: string, name: string, value: string): void {
    const record = this.live(objectType, id);
    record.properties[name] = value;
  }

  private live(objectType: HubSpotObjectType, id: string): HubSpotRecord {
    const record = this.records[objectType].get(id);
    if (!record || record.archived) throw new HubSpotApiError(404, "Object not found");
    return record;
  }

  private now(): string {
    return new Date().toISOString();
  }

  private pick(record: HubSpotRecord, properties: readonly string[]): HubSpotRecord {
    return {
      ...copy(record),
      properties: Object.fromEntries(properties.map((name) => [name, record.properties[name] ?? null])),
    };
  }

  // HubSpot refuses a deal pipeline or stage that does not exist, and a stage of another pipeline.
  private checkDeal(properties: Readonly<Record<string, HubSpotPropertyValue>>): void {
    const pipelineId = properties.pipeline;
    if (!pipelineId) throw new HubSpotApiError(400, "Property values were not valid: pipeline");
    const pipeline = this.pipelines.find((candidate) => candidate.id === pipelineId && !candidate.archived);
    if (!pipeline) throw new HubSpotApiError(400, "Property values were not valid: pipeline");
    if (!pipeline.stages.some((stage) => stage.id === properties.dealstage && !stage.archived)) {
      throw new HubSpotApiError(400, "Property values were not valid: dealstage");
    }
  }

  async search(objectType: HubSpotObjectType, params: HubSpotSearchParams): Promise<HubSpotSearchResult> {
    const words = params.query.trim().toLowerCase();
    const matches = [...this.records[objectType].values()]
      .filter((record) => !record.archived)
      .filter((record) =>
        params.filters.every((filter) => (record.properties[filter.propertyName] ?? "") === filter.value),
      )
      .filter(
        (record) =>
          words === "" || Object.values(record.properties).some((value) => (value ?? "").toLowerCase().includes(words)),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    const offset = params.after ? Number(params.after) : 0;
    const page = matches.slice(offset, offset + params.limit);
    const next = offset + params.limit;
    return {
      total: matches.length,
      results: page.map((record) => this.pick(record, params.properties)),
      ...(next < matches.length ? { nextAfter: String(next) } : {}),
    };
  }

  async get(objectType: HubSpotObjectType, id: string, properties: readonly string[]): Promise<HubSpotRecord> {
    return this.pick(this.live(objectType, id), properties);
  }

  async create(objectType: HubSpotObjectType, properties: Readonly<Record<string, string>>): Promise<HubSpotRecord> {
    if (objectType === "contacts") {
      const email = properties.email?.toLowerCase();
      const taken = [...this.records.contacts.values()].some(
        (record) => !record.archived && record.properties.email?.toLowerCase() === email,
      );
      if (taken) throw new HubSpotApiError(409, "Contact already exists");
    }
    if (objectType === "deals") this.checkDeal(properties);
    const id = String(this.nextId++);
    const at = this.now();
    const record: HubSpotRecord = { id, properties: { ...properties }, createdAt: at, updatedAt: at, archived: false };
    this.records[objectType].set(id, record);
    this.writes.push({ method: "create", objectType, id });
    return copy(record);
  }

  async update(
    objectType: HubSpotObjectType,
    id: string,
    properties: Readonly<Record<string, HubSpotPropertyValue>>,
  ): Promise<HubSpotRecord> {
    const record = this.live(objectType, id);
    const next = { ...record.properties, ...properties };
    if (objectType === "deals" && ("pipeline" in properties || "dealstage" in properties)) this.checkDeal(next);
    record.properties = next;
    record.updatedAt = this.now();
    this.writes.push({ method: "update", objectType, id });
    return copy(record);
  }

  async archive(objectType: HubSpotObjectType, id: string): Promise<void> {
    const record = this.live(objectType, id);
    record.archived = true;
    this.writes.push({ method: "archive", objectType, id });
  }

  async createNote(input: HubSpotNoteInput): Promise<{ id: string }> {
    this.live(input.objectType, input.recordId);
    const id = String(this.nextId++);
    this.notes.push({ id, ...input });
    this.writes.push({ method: "note", objectType: "notes", id });
    return { id };
  }

  async dealPipelines(): Promise<HubSpotPipeline[]> {
    return copy(this.pipelines);
  }
}

// Runs HubSpot actions against a fake with no policy in between: tests, docs and fake mode.
export class FakeHubSpotExecutor {
  readonly client: FakeHubSpotClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(options: { client?: FakeHubSpotClient; tenantVerifiedDomains?: readonly string[] } = {}) {
    this.client = options.client ?? new FakeHubSpotClient();
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? HUBSPOT_DEMO_TENANT_DOMAINS;
  }

  context(): ActionContext<HubSpotClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = hubspotConnector.actions.find((candidate) => candidate.id === actionId);
    if (!action) throw new Error(`Unknown HubSpot action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
