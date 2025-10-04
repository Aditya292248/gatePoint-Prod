import { z } from "zod";

type ToolMeta = Record<string, unknown> | undefined;

export interface ToolExecutionContext {
  readonly tenantId: string;
  readonly agentId: string;
  readonly intent: string | null;
  readonly certificateSubjectPublicKey: string;
}

export interface ToolExecutionResult {
  readonly data: unknown;
  readonly metadata?: Record<string, unknown>;
  readonly webhookDelivery?: {
    readonly attempted: boolean;
    readonly url: string;
    readonly statusCode?: number;
    readonly error?: string;
  };
}

export class ToolExecutionError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ToolExecutionError";
  }
}

interface GeocodeResult {
  readonly display_name: string;
  readonly lat: string;
  readonly lon: string;
}

interface OpenMeteoResponse {
  readonly current?: {
    readonly time: string;
    readonly temperature_2m?: number;
    readonly relative_humidity_2m?: number;
    readonly wind_speed_10m?: number;
  };
}

interface OpenAqResponse {
  readonly results?: Array<{
    readonly city?: string;
    readonly country?: string;
    readonly measurements?: Array<{
      readonly parameter?: string;
      readonly value?: number;
      readonly unit?: string;
      readonly lastUpdated?: string;
    }>;
  }>;
}

interface SunriseSunsetResponse {
  readonly status?: string;
  readonly results?: {
    readonly sunrise?: string;
    readonly sunset?: string;
    readonly day_length?: string;
  };
}

const cityBriefingArgsSchema = z
  .object({
    city: z.string().min(1).max(128),
    country: z.string().min(1).max(128).optional(),
    webhook_url: z.string().url().optional(),
  })
  .strict();

const REQUEST_TIMEOUT_MS = 10_000;

async function fetchJson<T>(input: string, init: RequestInit | undefined, errorCode: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(input, {
      ...init,
      headers: {
        accept: "application/json",
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text();
      throw new ToolExecutionError(
        response.status,
        errorCode,
        `Upstream request failed with status ${response.status}.`,
        { body },
      );
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof ToolExecutionError) {
      throw error;
    }

    const message = error instanceof Error ? error.message : String(error);
    throw new ToolExecutionError(502, errorCode, `Failed to reach upstream service: ${message}`);
  } finally {
    clearTimeout(timeout);
  }
}

function parseFloatOrThrow(value: string, code: string, label: string): number {
  const parsed = Number.parseFloat(value);

  if (Number.isNaN(parsed)) {
    throw new ToolExecutionError(502, code, `Unable to parse ${label} from upstream response.`);
  }

  return parsed;
}

async function deliverWebhook(
  url: string,
  body: unknown,
): Promise<{ statusCode?: number; error?: string }> {
  try {
    const parsedUrl = new URL(url);

    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
      return { error: "Webhook URL must be http or https." };
    }

    const response = await fetch(parsedUrl.toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    return { statusCode: response.status };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: message };
  }
}

async function handleCityBriefing(
  rawArgs: unknown,
  meta: ToolMeta,
  context: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  const args = cityBriefingArgsSchema.parse(rawArgs ?? {});
  const query = `${args.city}${args.country ? `, ${args.country}` : ""}`;

  const geocodeResults = await fetchJson<GeocodeResult[]>(
    `https://geocode.maps.co/search?q=${encodeURIComponent(query)}`,
    undefined,
    "geocode_failed",
  );

  if (!Array.isArray(geocodeResults) || geocodeResults.length === 0) {
    throw new ToolExecutionError(404, "location_not_found", `No map data found for ${query}.`);
  }

  const primaryLocation = geocodeResults[0];
  const latitude = parseFloatOrThrow(primaryLocation.lat, "invalid_latitude", "latitude");
  const longitude = parseFloatOrThrow(primaryLocation.lon, "invalid_longitude", "longitude");

  const weather = await fetchJson<OpenMeteoResponse>(
    `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,relative_humidity_2m,wind_speed_10m`,
    undefined,
    "weather_unavailable",
  );

  const airQuality = await fetchJson<OpenAqResponse>(
    `https://api.openaq.org/v2/latest?coordinates=${latitude},${longitude}&limit=1`,
    undefined,
    "air_quality_unavailable",
  );

  const daylight = await fetchJson<SunriseSunsetResponse>(
    `https://api.sunrise-sunset.org/json?lat=${latitude}&lng=${longitude}&formatted=0`,
    undefined,
    "sunlight_unavailable",
  );

  const measurement = airQuality.results?.[0]?.measurements?.[0];
  const summary = {
    location: {
      name: primaryLocation.display_name,
      latitude,
      longitude,
    },
    weather: {
      observed_at: weather.current?.time ?? null,
      temperature_c: weather.current?.temperature_2m ?? null,
      relative_humidity_percent: weather.current?.relative_humidity_2m ?? null,
      wind_speed_m_s: weather.current?.wind_speed_10m ?? null,
    },
    air_quality: measurement
      ? {
          parameter: measurement.parameter ?? null,
          value: measurement.value ?? null,
          unit: measurement.unit ?? null,
          last_updated: measurement.lastUpdated ?? null,
        }
      : null,
    daylight: {
      sunrise_utc: daylight.results?.sunrise ?? null,
      sunset_utc: daylight.results?.sunset ?? null,
      day_length: daylight.results?.day_length ?? null,
    },
    sources: [
      "https://geocode.maps.co",
      "https://api.open-meteo.com/v1/forecast",
      "https://api.openaq.org/v2/latest",
      "https://api.sunrise-sunset.org/json",
    ],
  } as const;

  let webhookDelivery: ToolExecutionResult["webhookDelivery"] | undefined;

  if (args.webhook_url) {
    const webhookBody = {
      intent: context.intent,
      tenant_id: context.tenantId,
      agent_id: context.agentId,
      generated_at: new Date().toISOString(),
      briefing: summary,
      meta,
    };

    const delivery = await deliverWebhook(args.webhook_url, webhookBody);
    webhookDelivery = {
      attempted: true,
      url: args.webhook_url,
      ...delivery,
    };
  }

  return {
    data: summary,
    metadata: {
      query,
      correlation_id: typeof meta?.correlation_id === "string" ? meta.correlation_id : undefined,
    },
    webhookDelivery,
  };
}

export async function executeTool(
  toolId: string,
  args: unknown,
  meta: ToolMeta,
  context: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  switch (toolId) {
    case "city.briefing":
      return handleCityBriefing(args, meta, context);
    default:
      throw new ToolExecutionError(404, "tool_not_found", `No handler registered for tool_id "${toolId}".`);
  }
}

