import { randomUUID } from "crypto";

import {
  ConduitClient,
  type GatewayHttpRequest,
  type HttpToolCallData,
  type ToolCallResult,
} from "../client";
import { derivePublicKeyB64Url } from "../crypto";

export interface CityBriefingAgentOptions {
  readonly baseUrl: string;
  readonly tenantId: string;
  readonly agentId: string;
  readonly agentPrivateKey: string;
  readonly tenantApiKey: string;
  readonly toolId?: string;
  readonly defaultCountry?: string;
  readonly defaultWebhookUrl?: string;
}

export interface CityBriefingToolData {
  readonly location: {
    readonly name: string;
    readonly latitude: number;
    readonly longitude: number;
  };
  readonly weather: {
    readonly observed_at: string | null;
    readonly temperature_c: number | null;
    readonly relative_humidity_percent: number | null;
    readonly wind_speed_m_s: number | null;
  };
  readonly air_quality: {
    readonly parameter: string | null;
    readonly value: number | null;
    readonly unit: string | null;
    readonly last_updated: string | null;
  } | null;
  readonly daylight: {
    readonly sunrise_utc: string | null;
    readonly sunset_utc: string | null;
    readonly day_length: string | null;
  };
  readonly sources: readonly string[];
}

export interface CityBriefingRunResult {
  readonly intent: string;
  readonly city: string;
  readonly country?: string;
  readonly webhookUrl?: string;
  readonly summary: CityBriefingToolData;
  readonly calls: {
    readonly geocode: ToolCallResult<HttpToolCallData>;
    readonly weather: ToolCallResult<HttpToolCallData>;
    readonly airQuality: ToolCallResult<HttpToolCallData>;
    readonly daylight: ToolCallResult<HttpToolCallData>;
  };
  readonly webhookCall?: ToolCallResult<HttpToolCallData> | null;
}

interface GeocodeResult {
  readonly display_name: string;
  readonly lat: string;
  readonly lon: string;
}

interface OpenMeteoResponse {
  readonly current?: {
    readonly time?: string;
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

function parseFloatStrict(value: string, label: string): number {
  const parsed = Number.parseFloat(value);

  if (Number.isNaN(parsed)) {
    throw new Error(`Unable to parse ${label} from value "${value}".`);
  }

  return parsed;
}

export class CityBriefingAgent {
  private readonly client: ConduitClient;

  private readonly httpToolId: string;

  private registered = false;

  constructor(private readonly options: CityBriefingAgentOptions) {
    this.client = new ConduitClient({
      baseUrl: options.baseUrl,
      tenantId: options.tenantId,
      agentId: options.agentId,
      agentPrivateKey: options.agentPrivateKey,
      tenantApiKey: options.tenantApiKey,
    });
    this.httpToolId = options.toolId ?? "http.fetch";
  }

  private async ensureRegistered(): Promise<void> {
    if (this.registered) {
      return;
    }

    await this.client.registerAgent();

    const publicKey = await derivePublicKeyB64Url(this.options.agentPrivateKey);
    await this.client.issueCertificate(publicKey);

    this.registered = true;
  }

  private async performJsonRequest<T>(
    request: GatewayHttpRequest,
    intent: string,
    meta: Record<string, unknown>,
  ): Promise<{ call: ToolCallResult<HttpToolCallData>; data: T }> {
    const response = await this.client.callHttp<HttpToolCallData>(request, {
      toolId: this.httpToolId,
      intent,
      meta,
    });

    const result = response.result;

    if (result.status !== "succeeded") {
      throw new Error(
        `Gateway call failed with upstream status ${result.data.response.status} for stage "${meta.stage}".`,
      );
    }

    if (result.data.response.body_encoding !== "json") {
      throw new Error(`Gateway response body for stage "${meta.stage}" is not JSON.`);
    }

    return { call: result, data: result.data.response.body as T };
  }

  async run(city: string, country?: string, webhookUrl?: string): Promise<CityBriefingRunResult> {
    await this.ensureRegistered();

    const resolvedCountry = country ?? this.options.defaultCountry;
    const resolvedWebhook = webhookUrl ?? this.options.defaultWebhookUrl;
    const intent = "city_briefing";
    const correlationId = randomUUID();
    const baseMeta = {
      correlation_id: correlationId,
      requested_at: new Date().toISOString(),
      city,
      country: resolvedCountry ?? null,
    } as const;
    const query = `${city}${resolvedCountry ? `, ${resolvedCountry}` : ""}`;

    const geocode = await this.performJsonRequest<GeocodeResult[]>(
      {
        url: `https://geocode.maps.co/search?q=${encodeURIComponent(query)}`,
      },
      intent,
      { ...baseMeta, stage: "geocode" },
    );

    if (!Array.isArray(geocode.data) || geocode.data.length === 0) {
      throw new Error(`No geocoding results found for "${query}".`);
    }

    const location = geocode.data[0];
    const latitude = parseFloatStrict(location.lat, "latitude");
    const longitude = parseFloatStrict(location.lon, "longitude");

    const weather = await this.performJsonRequest<OpenMeteoResponse>(
      {
        url: `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,relative_humidity_2m,wind_speed_10m`,
      },
      intent,
      { ...baseMeta, stage: "weather" },
    );

    const airQuality = await this.performJsonRequest<OpenAqResponse>(
      {
        url: `https://api.openaq.org/v3/latest?coordinates=${latitude},${longitude}&limit=1`,
      },
      intent,
      { ...baseMeta, stage: "air_quality" },
    );

    const daylight = await this.performJsonRequest<SunriseSunsetResponse>(
      {
        url: `https://api.sunrise-sunset.org/json?lat=${latitude}&lng=${longitude}&formatted=0`,
      },
      intent,
      { ...baseMeta, stage: "daylight" },
    );

    const measurement = airQuality.data.results?.[0]?.measurements?.[0] ?? null;

    const summary: CityBriefingToolData = {
      location: {
        name: location.display_name,
        latitude,
        longitude,
      },
      weather: {
        observed_at: weather.data.current?.time ?? null,
        temperature_c: weather.data.current?.temperature_2m ?? null,
        relative_humidity_percent: weather.data.current?.relative_humidity_2m ?? null,
        wind_speed_m_s: weather.data.current?.wind_speed_10m ?? null,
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
        sunrise_utc: daylight.data.results?.sunrise ?? null,
        sunset_utc: daylight.data.results?.sunset ?? null,
        day_length: daylight.data.results?.day_length ?? null,
      },
      sources: [
        "https://geocode.maps.co",
        "https://api.open-meteo.com/v1/forecast",
        "https://api.openaq.org/v3/latest",
        "https://api.sunrise-sunset.org/json",
      ],
    } as const;

    let webhookCall: ToolCallResult<HttpToolCallData> | null = null;

    if (resolvedWebhook) {
      const webhookResponse = await this.client.callHttp<HttpToolCallData>(
        {
          url: resolvedWebhook,
          method: "POST",
          headers: { "content-type": "application/json" },
          payload: {
            intent,
            tenant_id: this.options.tenantId,
            agent_id: this.options.agentId,
            generated_at: new Date().toISOString(),
            briefing: summary,
            meta: baseMeta,
          },
        },
        {
          toolId: this.httpToolId,
          intent,
          meta: { ...baseMeta, stage: "webhook" },
        },
      );

      webhookCall = webhookResponse.result;
    }

    return {
      intent,
      city,
      country: resolvedCountry,
      webhookUrl: resolvedWebhook,
      summary,
      calls: {
        geocode: geocode.call,
        weather: weather.call,
        airQuality: airQuality.call,
        daylight: daylight.call,
      },
      webhookCall,
    };
  }
}
