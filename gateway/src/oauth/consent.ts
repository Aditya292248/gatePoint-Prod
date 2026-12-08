// The consent step of the OAuth flow: what the web app's consent screen shows, and what
// happens when the user approves or denies (routes/oauth/consent.ts serves both).
//
// A pending request (from /authorize) is bound to the first signed-in user who opens it, in the
// workspace of their session; for anyone else it does not exist (404). Approving creates or
// reuses the user's agent for this client ("Claude · Priya", kind MCP_CLIENT) and an OAuth
// AgentUserGrant, then issues a one-time authorization code for the client's redirect_uri.
import { randomUUID } from "crypto";
import { mcpToolName, presetSentences } from "@gatepoint/connectors";
import { GRID_ANY_AGENT, type GridCondition, type RequestPolicySummary } from "@gatepoint/policy";
import {
  AgentKind,
  OAuthClientRegistration,
  type Agent,
  type OAuthAuthorizationRequest,
  type OAuthClient,
  type Prisma,
} from "@prisma/client";

import { connectionKeys } from "../connections/match";
import { connectAvailable } from "../connections/providers";
import { HttpError } from "../lib/errors";
import { availableActionsFor } from "../mcp/tools";
import { connectorRegistry } from "../pipeline/connectors";
import { storedConditions } from "../policies/gridCells";
import { prisma } from "../prisma";
import { AUDIT_EVENTS, logAuditEventAsync, type AuditLogContext } from "../services/auditLog";
import { membershipIdFor } from "../utils/membership";
import { isLoopbackRedirect } from "./clientsStore";
import { describeConnectorAccounts } from "./consentConnectors";
import { AUTH_CODE_TTL_SECONDS, generateAuthCode, generateTokenFamilyId, secondsFromNow, sha256Hex } from "./secrets";

export interface ConsentActor {
  tenantId: string;
  userId: string;
}

type PendingRequest = OAuthAuthorizationRequest & { client: OAuthClient };

// No policy names this agent id, so only tenant-wide policies apply to an agent not created yet.
const NOT_YET_CREATED_AGENT = "oauth-consent-new-agent";
const MAX_AGENT_NAME_LENGTH = 120;

const notFound = () =>
  new HttpError(404, "authorization_request_not_found", "No such authorization request for this account.");

/**
 * Loads a pending request for `actor`, binding it to them if nobody has opened it yet.
 * 404 when it does not exist or belongs to someone else; 410 when it expired; 409 when it was
 * already approved or denied.
 */
export async function claimAuthorizationRequest(requestId: string, actor: ConsentActor): Promise<PendingRequest> {
  let row = await prisma.oAuthAuthorizationRequest.findUnique({ where: { id: requestId }, include: { client: true } });
  if (!row) throw notFound();

  if (row.tenantId === null) {
    await prisma.oAuthAuthorizationRequest.updateMany({
      where: { id: requestId, tenantId: null },
      data: { tenantId: actor.tenantId, userId: actor.userId },
    });
    row = await prisma.oAuthAuthorizationRequest.findUnique({ where: { id: requestId }, include: { client: true } });
    if (!row) throw notFound();
  }

  if (row.tenantId !== actor.tenantId || row.userId !== actor.userId) throw notFound();
  if (row.expiresAt.getTime() <= Date.now()) {
    throw new HttpError(
      410,
      "authorization_request_expired",
      "This authorization request expired; start again from the app.",
    );
  }
  if (row.decidedAt) {
    throw new HttpError(409, "authorization_request_decided", "This authorization request was already answered.");
  }
  return row;
}

/** The user's existing agent for this client in this workspace, if they authorized it before. */
async function findClientAgent(
  db: Prisma.TransactionClient,
  actor: ConsentActor,
  clientId: string,
): Promise<Agent | null> {
  return db.agent.findFirst({
    where: {
      tenantId: actor.tenantId,
      kind: AgentKind.MCP_CLIENT,
      oauthClientId: clientId,
      userGrants: { some: { userId: actor.userId, oauthClientId: clientId } },
    },
    orderBy: { createdAt: "asc" },
  });
}

function agentNameFor(client: OAuthClient, user: { email: string; displayName: string | null }): string {
  const name = `${client.name} · ${user.displayName?.trim() || user.email}`;
  return name.length > MAX_AGENT_NAME_LENGTH ? `${name.slice(0, MAX_AGENT_NAME_LENGTH - 1)}…` : name;
}

/**
 * Seeds the rule grid for a new MCP client agent.
 *
 * TODO(M5): seed the risk-tier defaults (read: Allow, write: Ask me, destructive: Block) once
 * the rule grid and its tier seeding exist. Until then a new agent has only the tenant-wide
 * connector policies, so tools/list shows nothing unless the tenant has one.
 */
async function seedMcpClientAgentDefaults(_db: Prisma.TransactionClient, _agent: Agent): Promise<void> {}

function hostOf(uri: string): string {
  try {
    return new URL(uri).host;
  } catch {
    return uri;
  }
}

function connectorNameOf(connectorId: string): string {
  return connectorRegistry.connector(connectorId)?.manifest.name ?? connectorId;
}

/**
 * Some calls end differently from the default: a request rule in any applicable policy (they combine
 * at evaluation, see @gatepoint/policy) leads to another effect.
 */
function hasExceptions(summary: RequestPolicySummary): boolean {
  return !summary.hardBlocked && summary.exceptions.length > 0;
}

/**
 * The grid condition rows that apply to an agent, by action: the All agents row's and the agent's
 * own (both apply, see policies/compileGrid.ts). Custom cells are left out: their policy was written
 * as JSON, so their rows may not say what the policy does.
 */
async function gridConditionsFor(tenantId: string, agentId: string | null): Promise<Map<string, GridCondition[]>> {
  const cells = await prisma.ruleGridCell.findMany({
    where: { tenantId, custom: false, agentKey: { in: agentId ? [GRID_ANY_AGENT, agentId] : [GRID_ANY_AGENT] } },
    select: { actionId: true, conditions: true },
  });
  const byAction = new Map<string, GridCondition[]>();
  for (const cell of cells) {
    const conditions = storedConditions(cell) ?? [];
    byAction.set(cell.actionId, [...(byAction.get(cell.actionId) ?? []), ...conditions]);
  }
  return byAction;
}

/** The JSON the consent screen renders (GET /v1/oauth/consent/:requestId). */
export async function describeAuthorizationRequest(request: PendingRequest, actor: ConsentActor) {
  const [tenant, user, agent, connections] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: actor.tenantId }, select: { id: true, name: true } }),
    prisma.portalUser.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { id: true, email: true, displayName: true },
    }),
    findClientAgent(prisma, actor, request.clientId),
    prisma.connection.findMany({
      where: {
        tenantId: actor.tenantId,
        userId: actor.userId,
        connectorId: { in: connectionKeys() },
      },
      select: { connectorId: true, status: true, externalEmail: true, grantedScopes: true, createdAt: true },
    }),
  ]);
  const actions = await availableActionsFor(
    { tenantId: actor.tenantId, userId: actor.userId, agentId: agent?.id ?? NOT_YET_CREATED_AGENT },
    { includeHardBlocked: true },
  );
  const conditions = await gridConditionsFor(actor.tenantId, agent?.id ?? null);
  // Every registered connector, with the connection a tool call would run through (a newer one in
  // ERROR never hides an ACTIVE one) and what the client could do with it.
  const accounts = describeConnectorAccounts(
    connectorRegistry.manifests,
    connections,
    new Set(actions.filter(({ policy }) => policy.hardBlocked).map(({ action }) => action.id)),
    connectAvailable,
  );
  const { client } = request;

  return {
    request: { id: request.id, expires_at: request.expiresAt.toISOString() },
    client: {
      client_id: client.clientId,
      name: client.name,
      logo_uri: client.logoUri,
      client_uri: client.clientUri,
      registration: client.registration === OAuthClientRegistration.METADATA_DOCUMENT ? "metadata_document" : "dynamic",
      // client_name is self-asserted; for a metadata document client, the host serving the
      // document is the identity that can be checked, so the screen should show it.
      client_id_host:
        client.registration === OAuthClientRegistration.METADATA_DOCUMENT ? hostOf(client.clientId) : null,
      redirect_uri: request.redirectUri,
      // The screen must show where the code goes, and warn when that is only a local app.
      redirect_host: hostOf(request.redirectUri),
      loopback_redirect: isLoopbackRedirect(request.redirectUri),
    },
    workspace: { tenant_id: tenant.id, name: tenant.name },
    user: { id: user.id, email: user.email, display_name: user.displayName },
    agent: { id: agent?.id ?? null, name: agent?.name ?? agentNameFor(client, user), exists: Boolean(agent) },
    tools: actions.map(({ action, policy, connected }) => ({
      name: mcpToolName(action),
      action_id: action.id,
      connector_id: action.connectorId,
      connector_name: connectorNameOf(action.connectorId),
      title: action.title,
      risk_tier: action.riskTier,
      // What the rules do when no condition matches: allow, require_approval, or deny (with a
      // rule that can still allow or ask for some calls).
      default_effect: policy.defaultEffect,
      // Some request rules lead to a different outcome than the default for some calls.
      has_exceptions: hasExceptions(policy),
      // Every call is denied whatever its arguments; the client never sees this tool.
      blocked: policy.hardBlocked,
      // The rule presets that narrow this tool, in plain words ("Can only use acme/web", "Will ask
      // you before committing to a default branch"). Empty for a blocked tool.
      limits: policy.hardBlocked ? [] : presetSentences(action, conditions.get(action.id) ?? []),
      // The user's connections cover what it needs (it may still be blocked by the rules).
      available: connected,
      // available, needs_connection, needs_scopes or blocked (see consentConnectors.ts).
      availability: accounts.availabilityOf(action, policy.hardBlocked),
    })),
    // One entry per registered connector: its state, account and Connect / Reconnect flow. The
    // screen offers them as optional shortcuts: Allow never waits for an account.
    connectors: accounts.connectors,
  };
}

export type ConsentDecision = "approve" | "deny";

export interface ConsentOutcome {
  /** Where the browser goes next: the client's redirect_uri with code (or error) and state. */
  redirectTo: string;
  agentId?: string;
  grantId?: string;
}

/** Records the user's decision. Approve issues the authorization code. */
export async function decideAuthorizationRequest(
  requestId: string,
  actor: ConsentActor,
  decision: ConsentDecision,
  context: AuditLogContext,
): Promise<ConsentOutcome> {
  const request = await claimAuthorizationRequest(requestId, actor);
  const redirect = new URL(request.redirectUri);
  const alreadyDecided = () =>
    new HttpError(409, "authorization_request_decided", "This authorization request was already answered.");
  const markDecided = (db: Prisma.TransactionClient) =>
    db.oAuthAuthorizationRequest.updateMany({
      where: { id: request.id, decidedAt: null, tenantId: actor.tenantId, userId: actor.userId },
      data: { decidedAt: new Date() },
    });

  if (decision === "deny") {
    if ((await markDecided(prisma)).count === 0) throw alreadyDecided();
    logAuditEventAsync(
      AUDIT_EVENTS.OAUTH_AUTHORIZATION_DENIED,
      {
        tenantId: actor.tenantId,
        userId: actor.userId,
        success: true,
        metadata: { clientId: request.clientId, clientName: request.client.name, requestId: request.id },
      },
      context,
    );
    redirect.searchParams.set("error", "access_denied");
    redirect.searchParams.set("error_description", "The user denied the request.");
    if (request.state !== null) redirect.searchParams.set("state", request.state);
    return { redirectTo: redirect.href };
  }

  const code = generateAuthCode();
  const result = await prisma.$transaction(async (tx) => {
    if ((await markDecided(tx)).count === 0) throw alreadyDecided();

    let agent = await findClientAgent(tx, actor, request.clientId);
    const agentCreated = !agent;
    if (!agent) {
      const user = await tx.portalUser.findUniqueOrThrow({
        where: { id: actor.userId },
        select: { email: true, displayName: true },
      });
      agent = await tx.agent.create({
        data: {
          id: randomUUID(),
          tenantId: actor.tenantId,
          name: agentNameFor(request.client, user),
          kind: AgentKind.MCP_CLIENT,
          oauthClientId: request.clientId,
        },
      });
      await seedMcpClientAgentDefaults(tx, agent);
    }

    const grant =
      (await tx.agentUserGrant.findFirst({
        where: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          agentId: agent.id,
          oauthClientId: request.clientId,
          revokedAt: null,
        },
      })) ??
      (await tx.agentUserGrant.create({
        data: {
          tenantId: actor.tenantId,
          userId: actor.userId,
          membershipId: await membershipIdFor(actor.tenantId, actor.userId, tx),
          agentId: agent.id,
          oauthClientId: request.clientId,
        },
      }));

    await tx.oAuthAuthCode.create({
      data: {
        codeHash: sha256Hex(code),
        clientId: request.clientId,
        tenantId: actor.tenantId,
        userId: actor.userId,
        agentId: agent.id,
        grantId: grant.id,
        codeChallenge: request.codeChallenge,
        redirectUri: request.redirectUri,
        resource: request.resource,
        scopes: request.scopes,
        familyId: generateTokenFamilyId(),
        expiresAt: secondsFromNow(AUTH_CODE_TTL_SECONDS),
      },
    });
    return { agentId: agent.id, grantId: grant.id, agentCreated };
  });

  logAuditEventAsync(
    AUDIT_EVENTS.OAUTH_AUTHORIZATION_APPROVED,
    {
      tenantId: actor.tenantId,
      userId: actor.userId,
      agentId: result.agentId,
      success: true,
      metadata: {
        clientId: request.clientId,
        clientName: request.client.name,
        requestId: request.id,
        grantId: result.grantId,
        agentCreated: result.agentCreated,
      },
    },
    context,
  );

  redirect.searchParams.set("code", code);
  if (request.state !== null) redirect.searchParams.set("state", request.state);
  return { redirectTo: redirect.href, agentId: result.agentId, grantId: result.grantId };
}
