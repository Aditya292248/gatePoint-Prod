// The slice of the HubSpot CRM v3 API the actions use, as the HubSpotClient interface, and a fetch-based
// implementation of it. The gateway builds a HubSpotRestClient from the connection's OAuth access token
// (a public app with refresh tokens); FakeHubSpotClient (fake.ts) stands in for it in tests and the demo.
import { z } from "zod";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH } from "../http.js";

// HubSpot OAuth scopes (developers.hubspot.com, "Scopes"). Notes are engagements, which HubSpot
// covers with the contacts scopes; reading deal pipelines is covered by the deals read scope.
export const HUBSPOT_SCOPES = {
  contactsRead: "crm.objects.contacts.read",
  contactsWrite: "crm.objects.contacts.write",
  companiesRead: "crm.objects.companies.read",
  companiesWrite: "crm.objects.companies.write",
  dealsRead: "crm.objects.deals.read",
  dealsWrite: "crm.objects.deals.write",
} as const;

// The CRM objects the actions work on, by their v3 path names.
export const HUBSPOT_OBJECT_TYPES = ["contacts", "companies", "deals"] as const;
export type HubSpotObjectType = (typeof HUBSPOT_OBJECT_TYPES)[number];

// The properties read for each object type: what search and get return, and what lookup needs.
export const HUBSPOT_PROPERTIES: Readonly<Record<HubSpotObjectType, readonly string[]>> = {
  contacts: ["email", "firstname", "lastname", "phone", "company", "jobtitle", "lifecyclestage", "hubspot_owner_id"],
  companies: ["name", "domain", "industry", "city", "country", "phone", "lifecyclestage", "hubspot_owner_id"],
  deals: ["dealname", "amount", "pipeline", "dealstage", "closedate", "hubspot_owner_id"],
};

// HUBSPOT_DEFINED association type ids from a note to each object ("Associations v4", note to object).
export const HUBSPOT_NOTE_ASSOCIATION_TYPES: Readonly<Record<HubSpotObjectType, number>> = {
  contacts: 202,
  companies: 190,
  deals: 214,
};

// CRM record ids are numeric strings.
export const HUBSPOT_RECORD_ID_PATTERN = /^[0-9]{1,20}$/;

export type HubSpotPropertyValue = string | null;

export interface HubSpotRecord {
  id: string;
  properties: Record<string, HubSpotPropertyValue>;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
}

export interface HubSpotStage {
  id: string;
  label: string;
  // A won or lost stage: the deal is closed once it is there.
  isClosed: boolean;
  archived: boolean;
}

export interface HubSpotPipeline {
  id: string;
  label: string;
  archived: boolean;
  // In display order.
  stages: HubSpotStage[];
}

// One filter of a search, as HubSpot's search API takes it. Only EQ is used.
export interface HubSpotFilter {
  propertyName: string;
  operator: "EQ";
  value: string;
}

export interface HubSpotSearchParams {
  // Matched against the object's default searchable properties. Empty matches every record.
  query: string;
  filters: readonly HubSpotFilter[];
  properties: readonly string[];
  limit: number;
  // paging.next.after of the previous page.
  after?: string;
}

export interface HubSpotSearchResult {
  total: number;
  results: HubSpotRecord[];
  nextAfter?: string;
}

export interface HubSpotNoteInput {
  // HTML or plain text.
  body: string;
  // When the note happened, as an ISO instant.
  timestamp: string;
  objectType: HubSpotObjectType;
  recordId: string;
}

export interface HubSpotClient {
  search(objectType: HubSpotObjectType, params: HubSpotSearchParams): Promise<HubSpotSearchResult>;
  // A 404 when the record does not exist or is archived.
  get(objectType: HubSpotObjectType, id: string, properties: readonly string[]): Promise<HubSpotRecord>;
  create(objectType: HubSpotObjectType, properties: Readonly<Record<string, string>>): Promise<HubSpotRecord>;
  update(
    objectType: HubSpotObjectType,
    id: string,
    properties: Readonly<Record<string, HubSpotPropertyValue>>,
  ): Promise<HubSpotRecord>;
  // Moves the record to the recycling bin.
  archive(objectType: HubSpotObjectType, id: string): Promise<void>;
  createNote(input: HubSpotNoteInput): Promise<{ id: string }>;
  dealPipelines(): Promise<HubSpotPipeline[]>;
}

export type HubSpotApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

export class HubSpotApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: HubSpotApiErrorKind = "http",
  ) {
    super(message);
    this.name = "HubSpotApiError";
  }
}

export const HUBSPOT_API_BASE_URL = "https://api.hubapi.com";

export interface HubSpotRestClientOptions {
  getAccessToken: () => string | Promise<string>;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const recordJson = z.object({
  id: z.string(),
  properties: z.record(z.string().nullable()).default({}),
  createdAt: z.string().default(""),
  updatedAt: z.string().default(""),
  archived: z.boolean().default(false),
});

const searchJson = z.object({
  total: z.number().int().min(0).default(0),
  results: z.array(recordJson),
  paging: z.object({ next: z.object({ after: z.string() }).optional() }).optional(),
});

const stageJson = z.object({
  id: z.string(),
  label: z.string().default(""),
  archived: z.boolean().default(false),
  // HubSpot sends the metadata values as strings ("true", "1.0").
  metadata: z.record(z.unknown()).default({}),
});

const pipelinesJson = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      label: z.string().default(""),
      archived: z.boolean().default(false),
      stages: z.array(stageJson).default([]),
    }),
  ),
});

const noteJson = z.object({ id: z.string() });

function toStage(json: z.infer<typeof stageJson>): HubSpotStage {
  const closed = json.metadata.isClosed;
  return { id: json.id, label: json.label, archived: json.archived, isClosed: closed === true || closed === "true" };
}

export class HubSpotRestClient implements HubSpotClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HubSpotRestClientOptions) {
    this.baseUrl = (options.baseUrl ?? HUBSPOT_API_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  // One API call: JSON in, parsed JSON out (null for 204). Every failure becomes a HubSpotApiError.
  private async request<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${token}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      text = await response.text();
    } catch (error) {
      if (signal.aborted) {
        throw new HubSpotApiError(504, `HubSpot did not answer within ${this.timeoutMs} ms`, "timeout");
      }
      throw new HubSpotApiError(502, `Could not reach HubSpot: ${(error as Error).message}`, "network");
    }

    if (!response.ok) throw errorFromResponse(response, text);

    let json: unknown = null;
    if (response.status !== 204 && text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        throw new HubSpotApiError(502, `HubSpot answered ${method} with a body that is not JSON`, "network");
      }
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new HubSpotApiError(502, `HubSpot answered ${method} in an unexpected shape`, "network");
    }
    return parsed.data;
  }

  async search(objectType: HubSpotObjectType, params: HubSpotSearchParams): Promise<HubSpotSearchResult> {
    const body = {
      ...(params.query ? { query: params.query } : {}),
      filterGroups: params.filters.length ? [{ filters: params.filters }] : [],
      properties: params.properties,
      limit: params.limit,
      ...(params.after ? { after: params.after } : {}),
      sorts: [{ propertyName: "hs_lastmodifieddate", direction: "DESCENDING" }],
    };
    const json = await this.request("POST", `/crm/v3/objects/${objectType}/search`, searchJson, body);
    return {
      total: json.total,
      results: json.results,
      ...(json.paging?.next?.after ? { nextAfter: json.paging.next.after } : {}),
    };
  }

  async get(objectType: HubSpotObjectType, id: string, properties: readonly string[]): Promise<HubSpotRecord> {
    const query = new URLSearchParams({ properties: properties.join(","), archived: "false" });
    return this.request("GET", `/crm/v3/objects/${objectType}/${encodeURIComponent(id)}?${query}`, recordJson);
  }

  async create(objectType: HubSpotObjectType, properties: Readonly<Record<string, string>>): Promise<HubSpotRecord> {
    return this.request("POST", `/crm/v3/objects/${objectType}`, recordJson, { properties });
  }

  async update(
    objectType: HubSpotObjectType,
    id: string,
    properties: Readonly<Record<string, HubSpotPropertyValue>>,
  ): Promise<HubSpotRecord> {
    // HubSpot clears a property set to "".
    const body = Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, value ?? ""]));
    return this.request("PATCH", `/crm/v3/objects/${objectType}/${encodeURIComponent(id)}`, recordJson, {
      properties: body,
    });
  }

  async archive(objectType: HubSpotObjectType, id: string): Promise<void> {
    await this.request("DELETE", `/crm/v3/objects/${objectType}/${encodeURIComponent(id)}`, z.unknown());
  }

  async createNote(input: HubSpotNoteInput): Promise<{ id: string }> {
    const body = {
      properties: { hs_note_body: input.body, hs_timestamp: input.timestamp },
      associations: [
        {
          to: { id: input.recordId },
          types: [
            {
              associationCategory: "HUBSPOT_DEFINED",
              associationTypeId: HUBSPOT_NOTE_ASSOCIATION_TYPES[input.objectType],
            },
          ],
        },
      ],
    };
    return this.request("POST", "/crm/v3/objects/notes", noteJson, body);
  }

  async dealPipelines(): Promise<HubSpotPipeline[]> {
    const json = await this.request("GET", "/crm/v3/pipelines/deals", pipelinesJson);
    return json.results.map((pipeline) => ({
      id: pipeline.id,
      label: pipeline.label,
      archived: pipeline.archived,
      stages: pipeline.stages.map(toStage),
    }));
  }
}

// HubSpot's error body: { status: "error", message, category | errorType, correlationId }.
function errorFromResponse(response: Response, text: string): HubSpotApiError {
  let message = "";
  let errorType = "";
  try {
    const json = JSON.parse(text) as { message?: unknown; errorType?: unknown; category?: unknown };
    if (typeof json.message === "string") message = json.message;
    if (typeof json.errorType === "string") errorType = json.errorType;
    else if (typeof json.category === "string") errorType = json.category;
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = (message || response.statusText || "HubSpot request failed").slice(0, MAX_ERROR_MESSAGE_LENGTH);
  if (response.status === 429 || errorType === "RATE_LIMIT" || errorType === "RATE_LIMITS") {
    return new HubSpotApiError(429, `HubSpot rate limit: ${message}`, "rate_limited");
  }
  return new HubSpotApiError(response.status, message);
}

// The REST client the gateway registers for the HubSpot connector.
export function createHubSpotClient(options: HubSpotRestClientOptions): HubSpotClient {
  return new HubSpotRestClient(options);
}
