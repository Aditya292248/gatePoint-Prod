// Authentication for /mcp: a bearer token resolved to the (tenant, agent, user) the call acts as.
//
// Two verifiers, tried in order: agent grant header tokens (gp_agt_..., created in the dashboard)
// and OAuth 2.1 access tokens (gp_oat_..., issued by src/oauth after the consent screen, bound
// to the /mcp audience). Both resolve to the same McpAuthContext, so the MCP handlers never
// see how the caller authenticated. A 401 points at the protected resource metadata
// (resource_metadata="..."), which is how MCP clients find the authorization server.
import type { NextFunction, Request, Response } from "express";

import { logger as defaultLogger } from "../lib/logger";
import { authorizationIsActive, findLiveAccessToken } from "../oauth/provider";
import { matchesHash } from "../oauth/secrets";
import { prisma } from "../prisma";
import { workspaceIsOpen } from "../utils/workspaceAccess";
import { parseAgentGrantToken } from "./grantTokens";

export interface McpAuthContext {
  tenantId: string;
  agentId: string;
  /** The PortalUser the agent acts for; their connections are used. */
  userId: string;
  /** How the caller authenticated, and the id of that credential (never the credential itself). */
  credential: { kind: "agent_grant" | "oauth"; id: string };
}

/**
 * Resolves a bearer token, or returns null when this verifier does not accept it (unknown,
 * malformed, revoked or for a user or agent that is gone). Must not log or store the token.
 */
export type McpTokenVerifier = (token: string) => Promise<McpAuthContext | null>;

export interface McpAuthOptions {
  verifiers: readonly McpTokenVerifier[];
  /**
   * Parameters of the WWW-Authenticate: Bearer challenge on a 401, besides error and
   * error_description (resource_metadata).
   */
  challengeParams?: () => Record<string, string>;
}

// Updating lastUsedAt on every call would write a row per tool call; once a minute is enough.
const LAST_USED_RESOLUTION_MS = 60_000;

function recordGrantUse(grant: { id: string; lastUsedAt: Date | null }): void {
  const now = new Date();
  if (grant.lastUsedAt && now.getTime() - grant.lastUsedAt.getTime() <= LAST_USED_RESOLUTION_MS) return;
  void prisma.agentUserGrant
    .update({ where: { id: grant.id }, data: { lastUsedAt: now } })
    .catch((error: unknown) =>
      defaultLogger.warn(
        { grantId: grant.id, err: error instanceof Error ? error.name : "unknown" },
        "Could not record grant use",
      ),
    );
}

/** Verifies gp_agt_ header tokens against AgentUserGrant (constant-time hash comparison). */
export const verifyAgentGrantToken: McpTokenVerifier = async (token) => {
  const parsed = parseAgentGrantToken(token);
  if (!parsed) return null;

  const grant = await prisma.agentUserGrant.findUnique({ where: { tokenPrefix: parsed.tokenPrefix } });
  if (!grant?.tokenHash || !matchesHash(token, grant.tokenHash) || grant.revokedAt) {
    return null;
  }

  // The grant only works while its agent exists in the tenant, its user is still a member and the
  // workspace's access has not ended.
  const [agent, membership, open] = await Promise.all([
    prisma.agent.findFirst({ where: { id: grant.agentId, tenantId: grant.tenantId }, select: { id: true } }),
    prisma.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId: grant.tenantId, userId: grant.userId } },
      select: { id: true },
    }),
    workspaceIsOpen(grant.tenantId, prisma),
  ]);
  if (!agent || !membership || !open) return null;

  recordGrantUse(grant);
  return {
    tenantId: grant.tenantId,
    agentId: grant.agentId,
    userId: grant.userId,
    credential: { kind: "agent_grant", id: grant.id },
  };
};

/**
 * Verifies OAuth access tokens: live (not expired or revoked), issued for `resource` (this
 * gateway's /mcp URL), and their grant, agent and tenant membership still stand.
 */
export function createOAuthAccessTokenVerifier(resource: URL): McpTokenVerifier {
  return async (token) => {
    const row = await findLiveAccessToken(token, resource);
    if (!row || !(await authorizationIsActive(row, prisma))) return null;

    const grant = await prisma.agentUserGrant.findUnique({
      where: { id: row.grantId },
      select: { id: true, lastUsedAt: true },
    });
    if (grant) recordGrantUse(grant);
    return {
      tenantId: row.tenantId,
      agentId: row.agentId,
      userId: row.userId,
      credential: { kind: "oauth", id: row.id },
    };
  };
}

export type McpRequest = Request & { mcpAuth?: McpAuthContext };

export function mcpAuthOf(req: Request): McpAuthContext {
  const auth = (req as McpRequest).mcpAuth;
  if (!auth) {
    throw new Error("authenticateMcp must run before the MCP handler");
  }
  return auth;
}

function quote(value: string): string {
  return `"${value.replace(/["\\]/g, "\\$&")}"`;
}

/**
 * Express middleware: reads `Authorization: Bearer <token>`, tries each verifier in order and
 * sets req.mcpAuth. Otherwise answers 401 with an RFC 6750 challenge: no error code when no
 * token was sent, error="invalid_token" when one was sent and refused.
 */
export function createMcpAuthMiddleware(options: McpAuthOptions) {
  const unauthorized = (res: Response, error?: { code: string; description: string }) => {
    const params: Record<string, string> = { realm: "gatepoint", ...(options.challengeParams?.() ?? {}) };
    if (error) {
      params.error = error.code;
      params.error_description = error.description;
    }
    const challenge = Object.entries(params)
      .map(([key, value]) => `${key}=${quote(value)}`)
      .join(", ");
    res.setHeader("WWW-Authenticate", `Bearer ${challenge}`);
    res.status(401).json({
      error: error?.code ?? "invalid_request",
      error_description: error?.description ?? "Send Authorization: Bearer <token>.",
    });
  };

  return function authenticateMcp(req: Request, res: Response, next: NextFunction): void {
    const header = req.header("authorization");
    const match = header ? /^Bearer[ ]+(\S+)\s*$/i.exec(header) : null;
    if (!match) {
      unauthorized(res);
      return;
    }

    void (async () => {
      for (const verify of options.verifiers) {
        const auth = await verify(match[1]);
        if (auth) {
          (req as McpRequest).mcpAuth = auth;
          next();
          return;
        }
      }
      unauthorized(res, { code: "invalid_token", description: "The token is unknown, malformed or revoked." });
    })().catch(next);
  };
}
