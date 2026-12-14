// What the connectors' fetch clients share: their defaults, their error shape, and the parts of an
// upstream call that do not depend on the provider.
import type { z } from "zod";

/** How long a client waits for one upstream request. */
export const DEFAULT_TIMEOUT_MS = 15_000;
/** The most upstream error text an error message keeps. */
export const MAX_ERROR_MESSAGE_LENGTH = 300;
/** The User-Agent of the clients that send one. */
export const DEFAULT_USER_AGENT = "gatepoint-gateway";

export type ApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// The base of each client's own error class. `status` is the provider's HTTP status, 429 for a rate
// limit however the provider signals one, 504 for a timeout and 502 when the provider could not be
// reached or answered with something that is not its API.
export class UpstreamApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: ApiErrorKind = "http",
  ) {
    super(message);
  }
}

// The provider a client calls: its name in error messages ("Google Calendar") and the client's own
// error class, so every failure the client throws is one of its errors.
export interface UpstreamApi {
  name: string;
  error(status: number, message: string, kind: ApiErrorKind): Error;
}

// Sends one request and reads its whole response with `read`, both within timeoutMs.
export async function fetchUpstream<T>(
  api: UpstreamApi,
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  read: (response: Response) => Promise<T>,
): Promise<{ response: Response; body: T }> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal });
    return { response, body: await read(response) };
  } catch (error) {
    if (signal.aborted) throw api.error(504, `${api.name} did not answer within ${timeoutMs} ms`, "timeout");
    throw api.error(502, `Could not reach ${api.name}: ${(error as Error).message}`, "network");
  }
}

// A successful response's JSON body (null when empty), checked against `schema`. `request` names the
// call in the error ("GET", "GET /repos/acme/web").
export function parseJsonBody<T extends z.ZodTypeAny>(
  api: UpstreamApi,
  request: string,
  text: string,
  schema: T,
): z.output<T> {
  let json: unknown = null;
  if (text !== "") {
    try {
      json = JSON.parse(text);
    } catch {
      throw api.error(502, `${api.name} answered ${request} with a body that is not JSON`, "network");
    }
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw api.error(502, `${api.name} answered ${request} in an unexpected shape`, "network");
  return parsed.data;
}

// The message of an error response: the provider's own, else the status text, kept short. The token
// never appears in it (it is only ever in the request headers).
export function errorMessage(api: UpstreamApi, response: Response, providerMessage: string): string {
  return (providerMessage || response.statusText || `${api.name} request failed`).slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

// Google's error body is { error: { code, message, errors: [{ reason }], status } }. Google signals a
// rate limit with 429, or with 403 and one of `rateLimitReasons`.
export function googleApiError(
  api: UpstreamApi,
  response: Response,
  text: string,
  rateLimitReasons: ReadonlySet<string>,
): Error {
  let message = "";
  let reasons: string[] = [];
  try {
    const json = JSON.parse(text) as { error?: { message?: unknown; errors?: { reason?: unknown }[] } };
    if (typeof json.error?.message === "string") message = json.error.message;
    if (Array.isArray(json.error?.errors)) {
      reasons = json.error.errors.map((e) => e?.reason).filter((r): r is string => typeof r === "string");
    }
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = errorMessage(api, response, message);
  const rateLimited =
    response.status === 429 || (response.status === 403 && reasons.some((r) => rateLimitReasons.has(r)));
  if (rateLimited) return api.error(429, `${api.name} rate limit: ${message}`, "rate_limited");
  return api.error(response.status, message, "http");
}
