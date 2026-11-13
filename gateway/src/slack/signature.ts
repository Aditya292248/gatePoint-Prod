/**
 * Verifies that a request came from Slack (https://api.slack.com/authentication/verifying-requests-from-slack):
 * X-Slack-Signature is "v0=" + hex(HMAC-SHA256(signing secret, "v0:{timestamp}:{raw body}")),
 * where the timestamp is X-Slack-Request-Timestamp (Unix seconds). Requests more than five
 * minutes from now are refused, so a captured request cannot be replayed later.
 */
import { createHmac, timingSafeEqual } from "crypto";

export const SLACK_SIGNATURE_VERSION = "v0";
/** How far X-Slack-Request-Timestamp may be from now, either way. */
export const SLACK_SIGNATURE_MAX_AGE_SECONDS = 5 * 60;

export const SLACK_SIGNATURE_HEADER = "x-slack-signature";
export const SLACK_TIMESTAMP_HEADER = "x-slack-request-timestamp";

export type SlackSignatureFailure = "missing_headers" | "invalid_timestamp" | "stale_timestamp" | "invalid_signature";

export type SlackSignatureResult = { ok: true } | { ok: false; reason: SlackSignatureFailure };

export type SlackRequestHeaders = Record<string, string | string[] | undefined>;

const TIMESTAMP = /^[0-9]{1,12}$/;
const SIGNATURE = /^v0=([0-9a-f]{64})$/;

/** A header by name, case-insensitively; undefined when absent or repeated. */
function header(headers: SlackRequestHeaders, name: string): string | undefined {
  let value = headers[name];
  if (value === undefined) {
    const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
    value = key === undefined ? undefined : headers[key];
  }
  return typeof value === "string" ? value.trim() : undefined;
}

/** The v0 signature Slack would send for `rawBody` at `timestamp` (Unix seconds, as sent). */
export function computeSlackSignature(rawBody: string | Buffer, timestamp: string, signingSecret: string): string {
  const hmac = createHmac("sha256", signingSecret);
  hmac.update(`${SLACK_SIGNATURE_VERSION}:${timestamp}:`);
  hmac.update(rawBody);
  return `${SLACK_SIGNATURE_VERSION}=${hmac.digest("hex")}`;
}

/**
 * Checks a request's Slack signature. `rawBody` must be the exact bytes Slack sent (before
 * any parsing), `now` is in milliseconds. The comparison is constant-time. Throws only when
 * `signingSecret` is empty (a configuration error, not a bad request).
 */
export function verifySlackSignature(
  rawBody: string | Buffer,
  headers: SlackRequestHeaders,
  signingSecret: string,
  now: number = Date.now(),
): SlackSignatureResult {
  if (!signingSecret) {
    throw new TypeError("verifySlackSignature needs the Slack app's signing secret.");
  }

  const timestamp = header(headers, SLACK_TIMESTAMP_HEADER);
  const signature = header(headers, SLACK_SIGNATURE_HEADER);
  if (!timestamp || !signature) {
    return { ok: false, reason: "missing_headers" };
  }
  if (!TIMESTAMP.test(timestamp)) {
    return { ok: false, reason: "invalid_timestamp" };
  }
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > SLACK_SIGNATURE_MAX_AGE_SECONDS) {
    return { ok: false, reason: "stale_timestamp" };
  }

  const presented = SIGNATURE.exec(signature.toLowerCase());
  if (!presented) {
    return { ok: false, reason: "invalid_signature" };
  }
  const expected = computeSlackSignature(rawBody, timestamp, signingSecret).slice(SLACK_SIGNATURE_VERSION.length + 1);
  // Both are 32 bytes: the regex above fixes the presented length.
  const valid = timingSafeEqual(Buffer.from(presented[1], "hex"), Buffer.from(expected, "hex"));
  return valid ? { ok: true } : { ok: false, reason: "invalid_signature" };
}
