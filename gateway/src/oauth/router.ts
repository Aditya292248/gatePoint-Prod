// The MCP OAuth 2.1 authorization server's endpoints, built from the SDK's handlers:
//
//   GET  /.well-known/oauth-protected-resource/mcp  RFC 9728 metadata for /mcp (also at the
//   GET  /.well-known/oauth-protected-resource      root, the spec's fallback)
//   GET  /.well-known/oauth-authorization-server    RFC 8414 metadata
//   GET  /authorize                                 -> 302 to the consent screen
//   POST /token                                     authorization_code, refresh_token
//   POST /register                                  RFC 7591 Dynamic Client Registration
//   POST /revoke                                    RFC 7009
//
// Client ID Metadata Documents need no endpoint: a URL client_id is resolved when /authorize
// or /token sees it (clientsStore.ts). The SDK handlers set CORS for any origin (browser-based
// MCP clients), so this router is mounted before the app's credentialed CORS middleware.
//
// Every endpoint but the metadata is rate limited per IP (RATE_LIMIT_OAUTH_PER_MIN), before
// anything touches the database.
import express, { type RequestHandler } from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { createOAuthMetadata } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { authorizationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/authorize.js";
import { clientRegistrationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/register.js";
import { metadataHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/metadata.js";
import { revocationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/revoke.js";
import { tokenHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/token.js";
import { TooManyRequestsError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthMetadata, OAuthProtectedResourceMetadata } from "@modelcontextprotocol/sdk/shared/auth.js";

import type { Config } from "../config";
import type { Logger } from "../lib/logger";
import { MCP_PATH } from "../mcp/paths";
import { withOAuthAuditContext } from "./auditContext";
import { PrismaClientsStore, SUPPORTED_AUTH_METHODS, verifyClientSecret } from "./clientsStore";
import { GatepointOAuthProvider } from "./provider";
import {
  AUTHORIZATION_SERVER_METADATA_PATH,
  PROTECTED_RESOURCE_METADATA_PATH,
  oauthUrlsFrom,
  type OAuthUrls,
} from "./urls";

export interface OAuthRouterOptions {
  config: Pick<Config, "oauth" | "webAppUrl"> & { rateLimits: Pick<Config["rateLimits"], "oauthPerMinute"> };
  log: Logger;
}

export interface OAuthServer {
  router: express.Router;
  urls: OAuthUrls;
  provider: GatepointOAuthProvider;
  metadata: OAuthMetadata;
  protectedResourceMetadata: OAuthProtectedResourceMetadata;
}

function limiter(limit: number, what: string): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: new TooManyRequestsError(`Too many ${what} requests. Try again later.`).toResponseObject(),
  });
}

export function createOAuthServer(options: OAuthRouterOptions): OAuthServer {
  const { config, log } = options;
  const urls = oauthUrlsFrom(config);
  const clientsStore = new PrismaClientsStore({ cimdDevAllowHosts: config.oauth.cimdDevAllowHosts, log });
  const provider = new GatepointOAuthProvider({ urls, clientsStore, log });
  const perMinute = config.rateLimits.oauthPerMinute;

  const metadata: OAuthMetadata = {
    ...createOAuthMetadata({ provider, issuerUrl: urls.issuer }),
    // Public clients (PKCE only) and DCR clients with a secret in the form body: the SDK's
    // default for /token, restated so that /revoke lists "none" too.
    token_endpoint_auth_methods_supported: [...SUPPORTED_AUTH_METHODS],
    revocation_endpoint_auth_methods_supported: [...SUPPORTED_AUTH_METHODS],
    client_id_metadata_document_supported: true,
  };
  const protectedResourceMetadata: OAuthProtectedResourceMetadata = {
    resource: urls.resource.href,
    authorization_servers: [metadata.issuer],
    bearer_methods_supported: ["header"],
    resource_name: "Gatepoint",
  };

  const router = express.Router();
  const formBody = express.urlencoded({ extended: false, limit: "10kb" });

  // The path-suffixed URL first: a router.use() path also matches everything below it.
  router.use(`${PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}`, metadataHandler(protectedResourceMetadata));
  router.use(PROTECTED_RESOURCE_METADATA_PATH, metadataHandler(protectedResourceMetadata));
  router.use(AUTHORIZATION_SERVER_METADATA_PATH, metadataHandler(metadata));

  router.use(
    new URL(metadata.authorization_endpoint).pathname,
    limiter(perMinute, "authorization"),
    withOAuthAuditContext,
    authorizationHandler({ provider, rateLimit: false }),
  );
  router.use(
    new URL(metadata.token_endpoint).pathname,
    cors(),
    limiter(perMinute, "token"),
    withOAuthAuditContext,
    formBody,
    verifyClientSecret(clientsStore),
    tokenHandler({ provider, rateLimit: false }),
  );
  router.use(
    new URL(metadata.registration_endpoint!).pathname,
    cors(),
    limiter(perMinute, "client registration"),
    withOAuthAuditContext,
    // Secrets do not expire: an MCP client has no way to rotate one, so expiry would only
    // break it a month later.
    clientRegistrationHandler({ clientsStore, rateLimit: false, clientSecretExpirySeconds: 0 }),
  );
  router.use(
    new URL(metadata.revocation_endpoint!).pathname,
    cors(),
    limiter(perMinute, "revocation"),
    withOAuthAuditContext,
    formBody,
    verifyClientSecret(clientsStore),
    revocationHandler({ provider, rateLimit: false }),
  );

  return { router, urls, provider, metadata, protectedResourceMetadata };
}
