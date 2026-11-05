import { createHash, randomBytes } from "crypto";
import { getPublicKey, hashes, sign, verify } from "@noble/ed25519";
import { describe, expect, it } from "vitest";

import { HttpError } from "../lib/errors";
import {
  buildSignedRequestCanonical,
  resolveSignatureHeaders,
  SIGNATURE_CORS_HEADERS,
  type SignatureHeaderPrefix,
} from "./signatureHeaders";

hashes.sha512 = (message: Uint8Array): Uint8Array => new Uint8Array(createHash("sha512").update(message).digest());

const textEncoder = new TextEncoder();
const privateKey = new Uint8Array(randomBytes(32));
const publicKey = getPublicKey(privateKey);

const DATE = "2026-11-04T12:00:00.000Z";
const NONCE = "bm9uY2UtMTIzNDU2Nzg";

const request = {
  tenantId: "tenant-a",
  agentId: "agent-a",
  method: "POST",
  path: "/v1/call",
  query: undefined,
  body: { tool_id: "http.fetch", args: { url: "https://example.org" } },
};

const toB64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const fromB64Url = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, "base64url"));

/** Signs the way an SDK does: canonical headers keyed by `signedPrefix`. */
function signWith(signedPrefix: SignatureHeaderPrefix): string {
  const canonical = buildSignedRequestCanonical({
    ...request,
    headers: {
      [`${signedPrefix}-date`]: DATE,
      [`${signedPrefix}-nonce`]: NONCE,
      [`${signedPrefix}-alg`]: "Ed25519",
    },
  });
  return toB64Url(sign(textEncoder.encode(canonical), privateKey));
}

/** Header values as sent on the wire under `sentPrefix`. */
function wireHeaders(sentPrefix: SignatureHeaderPrefix, signature: string): Record<string, string> {
  return {
    [`${sentPrefix}-date`]: DATE,
    [`${sentPrefix}-nonce`]: NONCE,
    [`${sentPrefix}-alg`]: "Ed25519",
    [`${sentPrefix}-signature`]: signature,
  };
}

const reader =
  (headers: Record<string, string>) =>
  (name: string): string | undefined =>
    headers[name];

/** What the gateway does: resolve headers, rebuild the canonical payload, verify. */
function gatewayVerifies(headers: Record<string, string>): boolean {
  const resolved = resolveSignatureHeaders(reader(headers));
  const canonical = buildSignedRequestCanonical({ ...request, headers: resolved.canonicalHeaders });
  return verify(fromB64Url(resolved.signature), textEncoder.encode(canonical), publicKey);
}

function expectHttpError(fn: () => unknown, status: number, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(HttpError);
  expect((caught as HttpError).status).toBe(status);
  expect((caught as HttpError).code).toBe(code);
}

describe("signed request headers", () => {
  it("verifies legacy x-conduit-* headers signed over x-conduit-* names (old SDKs)", () => {
    const headers = wireHeaders("x-conduit", signWith("x-conduit"));
    expect(resolveSignatureHeaders(reader(headers)).prefix).toBe("x-conduit");
    expect(gatewayVerifies(headers)).toBe(true);
  });

  it("verifies x-gatepoint-* headers signed over x-gatepoint-* names", () => {
    const headers = wireHeaders("x-gatepoint", signWith("x-gatepoint"));
    expect(resolveSignatureHeaders(reader(headers)).prefix).toBe("x-gatepoint");
    expect(gatewayVerifies(headers)).toBe(true);
  });

  it("rejects a signature over x-conduit-* names sent under x-gatepoint-* names", () => {
    expect(gatewayVerifies(wireHeaders("x-gatepoint", signWith("x-conduit")))).toBe(false);
  });

  it("rejects a signature over x-gatepoint-* names sent under x-conduit-* names", () => {
    expect(gatewayVerifies(wireHeaders("x-conduit", signWith("x-gatepoint")))).toBe(false);
  });

  it("rejects both header sets with different values with 400", () => {
    const headers = {
      ...wireHeaders("x-gatepoint", signWith("x-gatepoint")),
      ...wireHeaders("x-conduit", signWith("x-conduit")),
      "x-conduit-nonce": "different-nonce",
    };
    expectHttpError(() => resolveSignatureHeaders(reader(headers)), 400, "conflicting_signature_headers");
  });

  it("rejects a mix of partial header sets with 400", () => {
    const headers = {
      "x-gatepoint-date": DATE,
      "x-gatepoint-nonce": NONCE,
      "x-conduit-alg": "Ed25519",
      "x-conduit-signature": signWith("x-conduit"),
    };
    expectHttpError(() => resolveSignatureHeaders(reader(headers)), 400, "conflicting_signature_headers");
  });

  it("accepts identical duplicate sets and canonicalizes with x-gatepoint-* names", () => {
    const signature = signWith("x-gatepoint");
    const headers = { ...wireHeaders("x-gatepoint", signature), ...wireHeaders("x-conduit", signature) };
    expect(resolveSignatureHeaders(reader(headers)).prefix).toBe("x-gatepoint");
    expect(gatewayVerifies(headers)).toBe(true);
  });

  it("rejects an incomplete header set with 400 missing_signature_headers", () => {
    const { "x-gatepoint-nonce": _omitted, ...headers } = wireHeaders("x-gatepoint", signWith("x-gatepoint"));
    expectHttpError(() => resolveSignatureHeaders(reader(headers)), 400, "missing_signature_headers");
    expectHttpError(() => resolveSignatureHeaders(reader({})), 400, "missing_signature_headers");
  });

  it("lists both header families for CORS", () => {
    for (const name of ["X-Gatepoint-Signature", "X-Conduit-Signature", "X-Gatepoint-Date", "X-Conduit-Nonce"]) {
      expect(SIGNATURE_CORS_HEADERS).toContain(name);
    }
  });
});
