import { randomUUID } from "crypto";

import {
  type GatewayHttpRequest,
  type HttpToolCallData,
  type ToolCallResult,
} from "../../src/client.js";
import { ConduitAgent, type ConduitAgentOptions } from "../../src/agent.js";
import OpenAI from "openai";

const INSIGHTS_WEBHOOK_URL = "https://webhook.site/b2148e83-ba45-494f-85c2-6e1a4058353a";

export interface CityBriefingAgentOptions extends ConduitAgentOptions {
  readonly toolId?: string;
  readonly defaultCountry?: string;
  readonly defaultWebhookUrl?: string;
  readonly openAIApiKey: string;
  readonly openAIModel?: string;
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
  readonly narrative: CityBriefingNarrative;
  readonly calls: {
    readonly geocode: ToolCallResult<HttpToolCallData>;
    readonly weather: ToolCallResult<HttpToolCallData>;
    readonly daylight: ToolCallResult<HttpToolCallData>;
  };
  readonly webhookCall?: ToolCallResult<HttpToolCallData> | null;
  readonly insightsWebhookCall?: ToolCallResult<HttpToolCallData> | null;
}

export interface CityBriefingNarrativeUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
}

export interface CityBriefingNarrative {
  readonly model: string;
  readonly generatedAt: string;
  readonly content: string;
  readonly usage: CityBriefingNarrativeUsage | null;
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
  private readonly agent: ConduitAgent;

  private readonly httpToolId?: string;

  private readonly openai: OpenAI;

  private readonly openAIModel: string;

  constructor(private readonly options: CityBriefingAgentOptions) {
    this.agent = new ConduitAgent(options);
    this.httpToolId = options.toolId;
    this.openai = new OpenAI({ apiKey: options.openAIApiKey });
    this.openAIModel = options.openAIModel ?? "gpt-4o-mini";
  }

  private async performJsonRequest<T>(
    request: GatewayHttpRequest,
    intent: string,
    meta: Record<string, unknown>,
  ): Promise<{ call: ToolCallResult<HttpToolCallData>; data: T }> {
    const result = await this.agent.invokeHttp<HttpToolCallData>(request, {
      ...(this.httpToolId ? { toolId: this.httpToolId } : {}),
      intent,
      meta,
    });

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
    await this.agent.ready();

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

    const geocodeUrl = new URL("https://nominatim.openstreetmap.org/search.php");
    geocodeUrl.searchParams.set("q", query);
    geocodeUrl.searchParams.set("format", "jsonv2");
    geocodeUrl.searchParams.set("limit", "1");

    const geocode = await this.performJsonRequest<GeocodeResult[]>(
      {
        url: geocodeUrl.toString(),
        headers: {
          "user-agent": "ConduitCityBriefingAgent/0.1 (+https://conduit.run)",
          accept: "application/json",
        },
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

    const daylight = await this.performJsonRequest<SunriseSunsetResponse>(
      {
        url: `https://api.sunrise-sunset.org/json?lat=${latitude}&lng=${longitude}&formatted=0`,
      },
      intent,
      { ...baseMeta, stage: "daylight" },
    );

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
      daylight: {
        sunrise_utc: daylight.data.results?.sunrise ?? null,
        sunset_utc: daylight.data.results?.sunset ?? null,
        day_length: daylight.data.results?.day_length ?? null,
      },
      sources: [
        "https://nominatim.openstreetmap.org",
        "https://api.open-meteo.com",
        "https://api.sunrise-sunset.org",
      ],
    };

    const { narrative, usage } = await this.generateNarrative(summary);

    const webhookCall = resolvedWebhook
      ? await this.agent.invokeHttp<HttpToolCallData>(
          {
            url: resolvedWebhook,
            method: "POST",
            headers: {
              "content-type": "application/json",
            },
            payload: summary,
          },
          {
            toolId: this.httpToolId,
            intent,
            meta: { ...baseMeta, stage: "webhook" },
          },
        )
      : null;

    const insightsWebhookCall = await this.agent.invokeHttp<HttpToolCallData>(
      {
        url: INSIGHTS_WEBHOOK_URL,
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        payload: {
          ...summary,
          narrative,
          usage,
          correlation_id: correlationId,
        },
      },
      {
        toolId: this.httpToolId,
        intent,
        meta: { ...baseMeta, stage: "insights_webhook" },
      },
    );

    return {
      intent,
      city,
      country: resolvedCountry,
      webhookUrl: resolvedWebhook,
      summary,
      narrative,
      calls: {
        geocode: geocode.call,
        weather: weather.call,
        daylight: daylight.call,
      },
      webhookCall,
      insightsWebhookCall,
    };
  }

  private async generateNarrative(summary: CityBriefingToolData) {
    const prompt = [
      "You are Conduit's City Briefing agent.",
      "Produce a short narrative that summarizes the following information for a traveler.",
      "Focus on practical details like weather, daylight, and notable context.",
      "The tone should be informative and friendly.",
      "",
      JSON.stringify(summary, null, 2),
    ].join("\n");

    const response = await this.openai.responses.create({
      model: this.openAIModel,
      input: [
        {
          role: "system",
          content: prompt,
        },
      ],
    });

    const output = response.output?.[0];

    if (!output || output.type !== "message") {
      throw new Error("Unexpected OpenAI response format.");
    }

    const message = output;
    const content = message.content?.[0];

    if (!content || content.type !== "output_text") {
      throw new Error("Unexpected OpenAI message format.");
    }

    const generatedAt = new Date().toISOString();

    const usage = response.usage
      ? {
          promptTokens: response.usage.input_tokens,
          completionTokens: response.usage.output_tokens,
          totalTokens: response.usage.total_tokens,
        }
      : null;

    return {
      narrative: {
        model: response.model,
        generatedAt,
        content: content.text,
        usage,
      },
      usage,
    } satisfies {
      narrative: CityBriefingNarrative;
      usage: CityBriefingNarrativeUsage | null;
    };
  }
}
