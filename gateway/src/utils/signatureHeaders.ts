import { canonicalize } from "json-canonicalize";

import { HttpError } from "../lib/errors";

/**
 * Request-signing headers. Current SDKs send `x-gatepoint-*`; SDKs released before
 * the rename send `x-conduit-*`. Both are accepted.
 *
 * The header names are part of the signed canonical payload, so the gateway must
 * canonicalize with the names the client actually sent. A signature made over one
 * family of names does not verify when the values arrive under the other family.
 */
export const SIGNATURE_HEADER_PREFIXES = ["x-gatepoint", "x-conduit"] as const;

export type SignatureHeaderPrefix = (typeof SIGNATURE_HEADER_PREFIXES)[number];

const SIGNATURE_HEADER_FIELDS = ["date", "nonce", "signature", "alg"] as const;

type SignatureHeaderField = (typeof SIGNATURE_HEADER_FIELDS)[number];

/** Header names for CORS `allowedHeaders`, both families. */
export const SIGNATURE_CORS_HEADERS: readonly string[] = [
  "X-Gatepoint-Date",
  "X-Gatepoint-Nonce",
  "X-Gatepoint-Alg",
  "X-Gatepoint-Signature",
  "X-Conduit-Date",
  "X-Conduit-Nonce",
  "X-Conduit-Alg",
  "X-Conduit-Signature",
];

export interface ResolvedSignatureHeaders {
  prefix: SignatureHeaderPrefix;
  date: string;
  nonce: string;
  signature: string;
  alg: string;
  /** Header name of the date header as sent, for error messages. */
  dateHeaderName: string;
  /** The `headers` object of the canonical payload, keyed by the names the client sent. */
  canonicalHeaders: Record<string, string>;
}

type HeaderReader = (name: string) => string | undefined;

const readFamily = (
  read: HeaderReader,
  prefix: SignatureHeaderPrefix,
): Record<SignatureHeaderField, string | undefined> => {
  const values = {} as Record<SignatureHeaderField, string | undefined>;

  for (const field of SIGNATURE_HEADER_FIELDS) {
    values[field] = read(`${prefix}-${field}`);
  }

  return values;
};

const hasAny = (values: Record<SignatureHeaderField, string | undefined>): boolean =>
  SIGNATURE_HEADER_FIELDS.some((field) => typeof values[field] !== "undefined");

/**
 * Picks the signing-header family a request used.
 *
 * - Only `x-gatepoint-*` or only `x-conduit-*` present: that family is used.
 * - Both present: every field must carry the same value in both families,
 *   otherwise the request is rejected with 400 `conflicting_signature_headers`.
 *   Identical duplicates resolve to the `x-gatepoint-*` names.
 * - Any of the four headers missing from the chosen family: 400 `missing_signature_headers`.
 */
export function resolveSignatureHeaders(read: HeaderReader): ResolvedSignatureHeaders {
  const current = readFamily(read, "x-gatepoint");
  const legacy = readFamily(read, "x-conduit");

  let prefix: SignatureHeaderPrefix;
  let values: Record<SignatureHeaderField, string | undefined>;

  if (hasAny(current) && hasAny(legacy)) {
    const conflict = SIGNATURE_HEADER_FIELDS.some((field) => current[field] !== legacy[field]);

    if (conflict) {
      throw new HttpError(
        400,
        "conflicting_signature_headers",
        "Send either X-Gatepoint-* or X-Conduit-* signature headers, not both with different values.",
      );
    }

    prefix = "x-gatepoint";
    values = current;
  } else if (hasAny(legacy)) {
    prefix = "x-conduit";
    values = legacy;
  } else {
    prefix = "x-gatepoint";
    values = current;
  }

  const { date, nonce, signature, alg } = values;

  if (!date || !nonce || !signature || !alg) {
    throw new HttpError(400, "missing_signature_headers", "Required signature headers were not provided.");
  }

  return {
    prefix,
    date,
    nonce,
    signature,
    alg,
    dateHeaderName: prefix === "x-gatepoint" ? "X-Gatepoint-Date" : "X-Conduit-Date",
    canonicalHeaders: {
      [`${prefix}-date`]: date,
      [`${prefix}-nonce`]: nonce,
      [`${prefix}-alg`]: alg,
    },
  };
}

export interface SignedRequestCanonicalInput {
  tenantId: string;
  agentId: string;
  method: string;
  path: string;
  query: Record<string, unknown> | undefined;
  headers: Record<string, string>;
  body: unknown;
}

/** The canonical JSON string an agent signs for a signed request. Must match the partner SDK. */
export function buildSignedRequestCanonical(input: SignedRequestCanonicalInput): string {
  return canonicalize({
    tenant_id: input.tenantId,
    agent_id: input.agentId,
    method: input.method.toUpperCase(),
    path: input.path,
    query: input.query,
    headers: input.headers,
    body: typeof input.body === "undefined" ? null : input.body,
  });
}
