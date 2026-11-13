// verifySlackSignature against Slack's documented example and the ways a request can be forged
// or replayed. Negative cases: stale and future timestamps, a tampered body, a wrong secret,
// a malformed or missing signature.
import { createHmac } from "crypto";
import { describe, expect, it } from "vitest";

import { SLACK_SIGNATURE_MAX_AGE_SECONDS, computeSlackSignature, verifySlackSignature } from "./signature";

// The worked example from https://api.slack.com/authentication/verifying-requests-from-slack.
const DOC_SECRET = "8f742231b10e8888abcd99yyyzzz85a5"; // gitleaks:allow (Slack's published example, not a real secret)
const DOC_TIMESTAMP = "1531420618";
const DOC_BODY =
  "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c";
const DOC_SIGNATURE = "v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503";

const SECRET = "test-signing-secret";
const NOW_MS = 1_800_000_000_000;
const NOW_S = String(NOW_MS / 1000);
const BODY = "payload=%7B%22type%22%3A%22block_actions%22%7D";

function signed(body: string, timestamp = NOW_S, secret = SECRET) {
  return {
    "x-slack-request-timestamp": timestamp,
    "x-slack-signature": computeSlackSignature(body, timestamp, secret),
  };
}

describe("verifySlackSignature", () => {
  it("accepts Slack's documented example", () => {
    const headers = { "X-Slack-Request-Timestamp": DOC_TIMESTAMP, "X-Slack-Signature": DOC_SIGNATURE };
    expect(verifySlackSignature(DOC_BODY, headers, DOC_SECRET, Number(DOC_TIMESTAMP) * 1000)).toEqual({ ok: true });
  });

  it("computes v0=HMAC-SHA256(secret, 'v0:{ts}:{body}') in hex", () => {
    const expected = createHmac("sha256", SECRET).update(`v0:${NOW_S}:${BODY}`).digest("hex");
    expect(computeSlackSignature(BODY, NOW_S, SECRET)).toBe(`v0=${expected}`);
  });

  it("accepts a valid signature over a string or the same bytes as a Buffer", () => {
    expect(verifySlackSignature(BODY, signed(BODY), SECRET, NOW_MS)).toEqual({ ok: true });
    expect(verifySlackSignature(Buffer.from(BODY), signed(BODY), SECRET, NOW_MS)).toEqual({ ok: true });
  });

  it("accepts timestamps up to five minutes off in either direction", () => {
    const edge = SLACK_SIGNATURE_MAX_AGE_SECONDS * 1000;
    expect(verifySlackSignature(BODY, signed(BODY), SECRET, NOW_MS + edge).ok).toBe(true);
    expect(verifySlackSignature(BODY, signed(BODY), SECRET, NOW_MS - edge).ok).toBe(true);
  });

  it("rejects a stale timestamp, even with a correct signature (replay)", () => {
    const later = NOW_MS + (SLACK_SIGNATURE_MAX_AGE_SECONDS + 1) * 1000;
    expect(verifySlackSignature(BODY, signed(BODY), SECRET, later)).toEqual({ ok: false, reason: "stale_timestamp" });
  });

  it("rejects a timestamp from the future", () => {
    const earlier = NOW_MS - (SLACK_SIGNATURE_MAX_AGE_SECONDS + 1) * 1000;
    expect(verifySlackSignature(BODY, signed(BODY), SECRET, earlier)).toEqual({
      ok: false,
      reason: "stale_timestamp",
    });
  });

  it("rejects a tampered body", () => {
    const tampered = BODY.replace("block_actions", "view_submission");
    expect(verifySlackSignature(tampered, signed(BODY), SECRET, NOW_MS)).toEqual({
      ok: false,
      reason: "invalid_signature",
    });
  });

  it("rejects a re-signed timestamp without the matching signature", () => {
    const headers = { ...signed(BODY), "x-slack-request-timestamp": String(Number(NOW_S) + 1) };
    expect(verifySlackSignature(BODY, headers, SECRET, NOW_MS).ok).toBe(false);
  });

  it("rejects a signature made with the wrong secret", () => {
    expect(verifySlackSignature(BODY, signed(BODY, NOW_S, "someone-elses-secret"), SECRET, NOW_MS)).toEqual({
      ok: false,
      reason: "invalid_signature",
    });
  });

  it("rejects missing headers, a malformed timestamp and a malformed signature", () => {
    expect(verifySlackSignature(BODY, {}, SECRET, NOW_MS)).toEqual({ ok: false, reason: "missing_headers" });
    expect(verifySlackSignature(BODY, { "x-slack-signature": "v0=00" }, SECRET, NOW_MS).ok).toBe(false);
    expect(
      verifySlackSignature(BODY, { ...signed(BODY), "x-slack-request-timestamp": "12.5" }, SECRET, NOW_MS),
    ).toEqual({ ok: false, reason: "invalid_timestamp" });
    for (const signature of ["v0=abc", "v1=" + "0".repeat(64), "0".repeat(64), "v0=" + "z".repeat(64)]) {
      expect(verifySlackSignature(BODY, { ...signed(BODY), "x-slack-signature": signature }, SECRET, NOW_MS)).toEqual({
        ok: false,
        reason: "invalid_signature",
      });
    }
  });

  it("rejects repeated headers", () => {
    const headers = { ...signed(BODY), "x-slack-signature": [signed(BODY)["x-slack-signature"], "v0=00"] };
    expect(verifySlackSignature(BODY, headers, SECRET, NOW_MS)).toEqual({ ok: false, reason: "missing_headers" });
  });

  it("refuses to run without a signing secret", () => {
    expect(() => verifySlackSignature(BODY, signed(BODY), "", NOW_MS)).toThrow(TypeError);
  });
});
