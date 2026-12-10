// The authorization server's registered clients, in Postgres (OAuthClient). Two ways in:
//
// - Dynamic Client Registration (RFC 7591, POST /register): the SDK's handler validates the
//   metadata and generates the client_id (and a secret unless the client asked for
//   token_endpoint_auth_method "none"); registerClient stores it with only sha256(secret).
// - Client ID Metadata Documents: a client_id that is an https URL is resolved by fetching the
//   document there (clientMetadataDocument.ts). The row caches it until metadataExpiresAt
//   (the response's max-age, clamped to 5 minutes .. 1 day; 1 hour without one).
//
// Redirect URIs must be https, or http on a loopback host (native clients, RFC 8252). The
// SDK's /authorize then requires the requested redirect_uri to equal a registered one, apart
// from the port of a loopback URI.
import {
  InvalidClientError,
  InvalidClientMetadataError,
  InvalidRequestError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import {
  OAuthClientMetadataSchema,
  type OAuthClientInformationFull,
  type OAuthClientMetadata,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { OAuthClientRegistration, type OAuthClient, type Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";

import type { Logger } from "../lib/logger";
import { prisma } from "../prisma";
import { AUDIT_EVENTS, SYSTEM_AUDIT_TENANT, logAuditEventAsync } from "../services/auditLog";
import { currentAuditContext } from "./auditContext";
import {
  ClientMetadataFetchError,
  fetchClientMetadataDocument,
  type ClientMetadataFetchFailure,
} from "./clientMetadataDocument";
import { matchesHash, sha256Hex } from "./secrets";

export const SUPPORTED_AUTH_METHODS = ["none", "client_secret_post"] as const;
const SUPPORTED_GRANT_TYPES = new Set(["authorization_code", "refresh_token"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DEFAULT_CLIENT_NAME = "MCP client";
const MAX_CLIENT_ID_URL_LENGTH = 2048;

const CIMD_DEFAULT_TTL_SECONDS = 60 * 60;
const CIMD_MIN_TTL_SECONDS = 5 * 60;
const CIMD_MAX_TTL_SECONDS = 24 * 60 * 60;
const TRANSIENT_FETCH_FAILURES = new Set<ClientMetadataFetchFailure>(["timeout", "network_error", "dns_failed"]);

/** True when the client_id is a URL, i.e. should be resolved as a Client ID Metadata Document. */
export function isUrlClientId(clientId: string): boolean {
  return /^https?:\/\//i.test(clientId);
}

export function isLoopbackRedirect(uri: string): boolean {
  try {
    const url = new URL(uri);
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/** Why a redirect URI list is unacceptable, or undefined when every URI is fine. */
export function redirectUriProblem(uris: readonly string[]): string | undefined {
  if (uris.length === 0) return "At least one redirect_uri is required.";
  for (const uri of uris) {
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      return `redirect_uri ${uri} is not an absolute URL.`;
    }
    if (url.hash) return `redirect_uri ${uri} must not have a fragment.`;
    if (url.protocol !== "https:" && !isLoopbackRedirect(uri)) {
      return `redirect_uri ${uri} must use https (or http on localhost, 127.0.0.1 or [::1]).`;
    }
  }
  return undefined;
}

/**
 * Why the client's grant and response types are unacceptable, or undefined. A client must be able
 * to use the authorization code grant; other grant types it lists are not an error (Claude's
 * published metadata document also lists the JWT bearer grant), they are dropped by
 * withSupportedGrantTypes, since the token endpoint only implements authorization_code and
 * refresh_token anyway.
 */
function grantTypesProblem(metadata: OAuthClientMetadata): string | undefined {
  if (metadata.grant_types && !metadata.grant_types.includes("authorization_code")) {
    return "grant_types must include authorization_code: Gatepoint only issues tokens through the authorization code grant (and refresh_token).";
  }
  if (metadata.response_types?.some((type) => type !== "code")) {
    return 'Only the "code" response type is supported.';
  }
  return undefined;
}

/** The metadata with grant_types narrowed to the grants Gatepoint implements (when it lists any). */
function withSupportedGrantTypes<T extends OAuthClientMetadata>(metadata: T): T {
  if (!metadata.grant_types) return metadata;
  return { ...metadata, grant_types: metadata.grant_types.filter((grant) => SUPPORTED_GRANT_TYPES.has(grant)) };
}

/** Client metadata as stored and returned: the parsed metadata without any credential. */
function storableMetadata(metadata: OAuthClientMetadata): Prisma.InputJsonObject {
  return JSON.parse(JSON.stringify(metadata)) as Prisma.InputJsonObject;
}

function toClientInformation(row: OAuthClient): OAuthClientInformationFull {
  const metadata = row.metadata as OAuthClientMetadata;
  return {
    ...metadata,
    client_id: row.clientId,
    client_name: row.name,
    redirect_uris: row.redirectUris,
    token_endpoint_auth_method: row.tokenEndpointAuthMethod,
    client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
    // No client_secret: the SDK's client authentication then accepts the client without one,
    // and verifyClientSecret below checks DCR secrets against the stored hash first.
  };
}

/** Problems with a client_id URL itself, before anything is fetched. */
function clientIdUrlProblem(clientId: string): string | undefined {
  if (clientId.length > MAX_CLIENT_ID_URL_LENGTH) return "The client_id URL is too long.";
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return "The client_id is not a valid URL.";
  }
  if (url.href !== clientId) return "The client_id URL must be in normalized form.";
  if (url.hash || url.username || url.password) return "The client_id URL must not have a fragment or credentials.";
  if (url.pathname === "/") return "The client_id URL must have a path.";
  return undefined;
}

/** Validates a fetched Client ID Metadata Document for `clientId`. */
export function parseClientMetadataDocument(
  clientId: string,
  document: unknown,
): { metadata: OAuthClientMetadata; name: string } {
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    throw new InvalidClientError("The client metadata document must be a JSON object.");
  }
  const raw = document as Record<string, unknown>;
  if (raw.client_id !== clientId) {
    throw new InvalidClientError("The client metadata document's client_id does not match its URL.");
  }
  if ("client_secret" in raw || "client_secret_expires_at" in raw) {
    throw new InvalidClientError("A client metadata document must not contain a client secret.");
  }
  const parsed = OAuthClientMetadataSchema.safeParse(raw);
  if (!parsed.success) {
    throw new InvalidClientError(`The client metadata document is invalid: ${parsed.error.message}`);
  }
  const metadata = parsed.data;
  const name = typeof raw.client_name === "string" ? raw.client_name.trim() : "";
  if (!name) {
    throw new InvalidClientError("The client metadata document must have a client_name.");
  }
  const authMethod = metadata.token_endpoint_auth_method ?? "none";
  if (authMethod !== "none") {
    throw new InvalidClientError(
      `token_endpoint_auth_method "${authMethod}" is not supported for metadata document clients; use "none".`,
    );
  }
  const problem = redirectUriProblem(metadata.redirect_uris) ?? grantTypesProblem(metadata);
  if (problem) {
    throw new InvalidClientError(`The client metadata document is invalid: ${problem}`);
  }
  return { metadata: { ...withSupportedGrantTypes(metadata), token_endpoint_auth_method: "none" }, name };
}

function cacheTtlSeconds(maxAge: number | undefined): number {
  if (maxAge === undefined) return CIMD_DEFAULT_TTL_SECONDS;
  return Math.min(CIMD_MAX_TTL_SECONDS, Math.max(CIMD_MIN_TTL_SECONDS, maxAge));
}

export interface ClientsStoreOptions {
  cimdDevAllowHosts: readonly string[];
  log: Logger;
}

export class PrismaClientsStore implements OAuthRegisteredClientsStore {
  constructor(private readonly options: ClientsStoreOptions) {}

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    if (isUrlClientId(clientId)) {
      return toClientInformation(await this.resolveMetadataDocumentClient(clientId));
    }
    const row = await prisma.oAuthClient.findUnique({ where: { clientId } });
    return row && row.registration === OAuthClientRegistration.DYNAMIC ? toClientInformation(row) : undefined;
  }

  /** The stored row for a client, as needed by the provider (name, registration, secret hash). */
  async getClientRow(clientId: string): Promise<OAuthClient | null> {
    return prisma.oAuthClient.findUnique({ where: { clientId } });
  }

  async registerClient(
    client: Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">,
  ): Promise<OAuthClientInformationFull> {
    // The SDK generates client_id (a UUID) before calling this, so it is present at runtime.
    const full = client as OAuthClientInformationFull;
    const problem = redirectUriProblem(full.redirect_uris) ?? grantTypesProblem(full);
    if (problem) throw new InvalidClientMetadataError(problem);

    const requested = full.token_endpoint_auth_method;
    if (requested !== undefined && !(SUPPORTED_AUTH_METHODS as readonly string[]).includes(requested)) {
      throw new InvalidClientMetadataError(
        `token_endpoint_auth_method must be one of ${SUPPORTED_AUTH_METHODS.join(", ")}.`,
      );
    }
    // The SDK made a secret unless "none" was asked for; an unset method then means client_secret_post.
    const authMethod = full.client_secret ? "client_secret_post" : "none";

    const { client_secret: secret, client_secret_expires_at: _expiresAt, client_id: clientId, ...rest } = full;
    void _expiresAt;
    const metadata = withSupportedGrantTypes({
      ...rest,
      token_endpoint_auth_method: authMethod,
    } as OAuthClientMetadata);
    const name = metadata.client_name?.trim() || DEFAULT_CLIENT_NAME;

    const row = await prisma.oAuthClient.create({
      data: {
        clientId,
        registration: OAuthClientRegistration.DYNAMIC,
        name,
        logoUri: metadata.logo_uri ?? null,
        clientUri: metadata.client_uri ?? null,
        redirectUris: metadata.redirect_uris,
        tokenEndpointAuthMethod: authMethod,
        clientSecretHash: secret ? sha256Hex(secret) : null,
        metadata: storableMetadata(metadata),
      },
    });
    this.auditRegistered(row);

    return {
      ...toClientInformation(row),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    };
  }

  private auditRegistered(row: OAuthClient): void {
    logAuditEventAsync(
      AUDIT_EVENTS.OAUTH_CLIENT_REGISTERED,
      {
        tenantId: SYSTEM_AUDIT_TENANT,
        success: true,
        metadata: {
          clientId: row.clientId,
          clientName: row.name,
          registration: row.registration,
          redirectHosts: [...new Set(row.redirectUris.map((uri) => new URL(uri).host))],
        },
      },
      currentAuditContext(),
    );
  }

  private async resolveMetadataDocumentClient(clientId: string): Promise<OAuthClient> {
    const problem = clientIdUrlProblem(clientId);
    if (problem) throw new InvalidClientError(problem);

    const cached = await prisma.oAuthClient.findUnique({ where: { clientId } });
    if (cached && cached.registration !== OAuthClientRegistration.METADATA_DOCUMENT) {
      throw new InvalidClientError("Invalid client_id.");
    }
    if (cached?.metadataExpiresAt && cached.metadataExpiresAt.getTime() > Date.now()) {
      return cached;
    }

    let fetched;
    try {
      fetched = await fetchClientMetadataDocument(new URL(clientId), {
        devAllowHosts: this.options.cimdDevAllowHosts,
      });
    } catch (error) {
      if (!(error instanceof ClientMetadataFetchError)) throw error;
      // A document that was valid before keeps working through a transient outage of its host
      // (not when the host answers that it is gone). Retry in 5 minutes rather than on every call.
      if (cached && TRANSIENT_FETCH_FAILURES.has(error.reason)) {
        this.options.log.warn(
          { clientId, reason: error.reason },
          "Client metadata document refresh failed; using the cached copy",
        );
        return prisma.oAuthClient.update({
          where: { clientId },
          data: { metadataExpiresAt: new Date(Date.now() + CIMD_MIN_TTL_SECONDS * 1000) },
        });
      }
      throw new InvalidClientError(`Could not use the client metadata document: ${error.message}`);
    }

    const { metadata, name } = parseClientMetadataDocument(clientId, fetched.document);
    const data = {
      name,
      logoUri: metadata.logo_uri ?? null,
      clientUri: metadata.client_uri ?? null,
      redirectUris: metadata.redirect_uris,
      tokenEndpointAuthMethod: "none",
      clientSecretHash: null,
      metadata: storableMetadata(metadata),
      metadataExpiresAt: new Date(Date.now() + cacheTtlSeconds(fetched.maxAgeSeconds) * 1000),
    };
    const row = await prisma.oAuthClient.upsert({
      where: { clientId },
      create: { clientId, registration: OAuthClientRegistration.METADATA_DOCUMENT, ...data },
      update: data,
    });
    if (!cached) this.auditRegistered(row);
    return row;
  }
}

/**
 * Runs before the SDK's token and revocation handlers (after the form body is parsed): a DCR
 * client registered with client_secret_post must send its secret, checked against the stored
 * hash. Public clients and metadata document clients authenticate with PKCE alone.
 */
export function verifyClientSecret(store: PrismaClientsStore) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const clientId = body.client_id;
    if (typeof clientId !== "string" || isUrlClientId(clientId)) {
      next();
      return;
    }
    void (async () => {
      const row = await store.getClientRow(clientId);
      if (row?.clientSecretHash) {
        const secret = body.client_secret;
        if (typeof secret !== "string" || !matchesHash(secret, row.clientSecretHash)) {
          res.setHeader("Cache-Control", "no-store");
          res.status(401).json(new InvalidClientError("Invalid client credentials.").toResponseObject());
          return;
        }
      }
      next();
    })().catch((error: unknown) => {
      next(error instanceof Error ? error : new InvalidRequestError("Client authentication failed."));
    });
  };
}
