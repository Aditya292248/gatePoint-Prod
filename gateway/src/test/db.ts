// Helpers for tests that run against a real Postgres (TEST_DATABASE_URL). The schema must
// already exist: `pnpm --filter @gatepoint/gateway exec prisma migrate deploy`
// with DATABASE_URL pointing at the test database (CI does this before the tests).
//
// Import this module before anything that loads src/prisma.ts, and load the app with a
// dynamic import() after calling useTestDatabase(), so Prisma picks up the test URL.
import { createHash, randomBytes, randomUUID } from "crypto";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { MembershipRole, type PrismaClient } from "@prisma/client";
import type request from "supertest";

export const ROOT_TOKEN = "test-root-admin-token";

/**
 * The Cookie header of the browser that ran a connect flow's /start: its per-flow state cookie
 * (routes/connections/oauth2.ts connectStateCookie), holding `value` (the state, unless a test forges it).
 */
export function connectStateCookieHeader(state: string, value: string = state): string {
  return `gp_connect_oauth_${createHash("sha256").update(state).digest("hex").slice(0, 16)}=${value}`;
}

/** The value a response sets for cookie `name` (URI-decoded); undefined when it is unset or cleared. */
export function cookieValue(response: request.Response, name: string): string | undefined {
  const cookie = ([] as string[])
    .concat(response.headers["set-cookie"] ?? [])
    .find((value) => value.startsWith(`${name}=`));
  const value = cookie?.split(";")[0].slice(name.length + 1);
  return value ? decodeURIComponent(value) : undefined;
}

/** Starts `server` on a free loopback port and returns the port. */
export function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

/**
 * Points the app at TEST_DATABASE_URL and returns it, or returns undefined (the caller
 * skips its DB tests) when it is unset. In CI an unset URL is an error, so the isolation
 * tests can never be skipped silently there.
 */
export function useTestDatabase(): string | undefined {
  const url = process.env.TEST_DATABASE_URL;

  if (!url && process.env.CI) {
    throw new Error("TEST_DATABASE_URL must be set in CI; the tenant isolation tests need a real database.");
  }

  process.env.DATABASE_URL = url ?? "postgresql://test:test@localhost:5432/test";
  process.env.ROOT_ADMIN_TOKEN = ROOT_TOKEN;
  // Empty, not deleted, so a value in a local gateway/.env cannot come back (empty means no allowlist).
  process.env.ROOT_ADMIN_ALLOWED_IPS = "";
  // Open sign-up, whatever a local gateway/.env says (portal/signupAllowList.db.test.ts sets its own).
  process.env.SIGNUP_ALLOWED_EMAILS = "";
  // Emails are logged, not sent, whatever a local gateway/.env says (suites that send set their own).
  process.env.RESEND_API_KEY = "";
  process.env.EMAIL_FROM = "";
  // An Ask call answers approval_pending at once unless a test sets a hold (approvals.db.test.ts).
  process.env.APPROVAL_HOLD_MS ??= "0";
  // Tool-call rate limits are off unless a test passes its own (limits/rateLimit.db.test.ts), so
  // suites that make many calls as one agent are not refused.
  process.env.RATE_LIMIT_TOOL_CALLS_PER_MIN ??= "0";
  process.env.RATE_LIMIT_WRITE_TOOL_CALLS_PER_MIN ??= "0";

  return url;
}

export interface SeededTenant {
  tenantId: string;
  tenantName: string;
  agentId: string;
  agentName: string;
  /** An agent with no policy, for policy-create tests. */
  spareAgentId: string;
  /**
   * APPROVAL_PENDING gmail.forward calls made for the VIEWER, each with a PENDING (admin-imposed)
   * approval that expires in an hour.
   */
  toolCallIds: string[];
  /** The PENDING approval of each of toolCallIds, in the same order. */
  approvalIds: string[];
  policyIdentifier: string;
  patId: string;
  /** An active MCP grant of the REVIEWER for agentId (its token is grantToken). */
  grantId: string;
  grantToken: string;
  /** An ACTIVE Gmail connection owned by the REVIEWER (no vaulted credential). */
  connectionId: string;
  connectionEmail: string;
  userIds: { admin: string; reviewer: string; viewer: string };
  /** Header credentials (X-Root-Admin-Token) for each role, plus an ADMIN PAT. */
  tokens: { admin: string; reviewer: string; viewer: string; pat: string };
}

export function policyDocument(tenantId: string, policyId: string, agentId: string) {
  return {
    policy_id: policyId,
    schema_version: "2024-05-01",
    name: `Policy ${policyId}`,
    scope: { tenant_id: tenantId, agent_id: agentId, tool_id: "*" },
    default_effect: "allow",
    rules: [],
  };
}

/**
 * Writes `document` as the enabled version of its policy_id the way the JSON policy routes did
 * before they were removed (a policy a user wrote by hand), and flags the grid cell behind a
 * grid:<agentKey>:<actionId> id custom, as those routes did. For tests of existing hand-written
 * policies: the only way left to create one.
 */
export async function writeHandWrittenPolicy(prisma: PrismaClient, tenantId: string, document: unknown) {
  const { savePolicyVersion } = await import("../utils/policyUpdate");
  return prisma.$transaction(async (tx) => {
    const saved = await savePolicyVersion(tx, tenantId, document, { createIfMissing: true, recordAs: null });
    await tx.ruleGridCell.updateMany({
      where: { tenantId, compiledPolicyIdentifier: saved.created.policyIdentifier },
      data: { custom: true },
    });
    return saved.created;
  });
}

/**
 * Creates a tenant with users of every role, an agent, tool calls, an allow policy for the agent, a PAT
 * and a Gmail connection.
 */
export async function seedTenant(prisma: PrismaClient, label: string, toolCallCount = 1): Promise<SeededTenant> {
  const { createPortalSession } = await import("../utils/session");
  const { generateApiKey, hashApiKey } = await import("../utils/security");
  const { generateAgentGrantToken } = await import("../mcp/grantTokens");
  const { hashArgs } = await import("../pipeline/executeAction");

  const suffix = randomBytes(4).toString("hex");
  const tenantId = `iso-${label}-${suffix}`;
  const tenantName = `Isolation ${label} ${suffix}`;
  const agentId = randomUUID();
  const agentName = `agent-${label}-${suffix}`;
  const spareAgentId = randomUUID();
  const policyIdentifier = `policy-${label}-${suffix}`;

  await prisma.tenant.create({ data: { id: tenantId, name: tenantName } });

  const sessionFor = async (role: MembershipRole) => {
    const user = await prisma.portalUser.create({
      data: { email: `${role.toLowerCase()}-${label}-${suffix}@example.test`, passwordHash: "not-a-real-hash" },
    });
    const membership = await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    const { token } = await createPortalSession({ tenantId, userId: user.id, role });
    return { userId: user.id, membershipId: membership.id, token };
  };

  const admin = await sessionFor(MembershipRole.ADMIN);
  const reviewer = await sessionFor(MembershipRole.REVIEWER);
  const viewer = await sessionFor(MembershipRole.VIEWER);

  const patToken = generateApiKey();
  const pat = await prisma.portalPersonalAccessToken.create({
    data: {
      tenantId,
      userId: admin.userId,
      membershipId: admin.membershipId,
      role: MembershipRole.ADMIN,
      name: "isolation test",
      tokenHash: await hashApiKey(patToken),
      tokenPrefix: patToken.slice(0, 8),
      scopes: [],
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });

  await prisma.agent.create({ data: { id: agentId, tenantId, name: agentName, registeredAt: new Date() } });
  await prisma.agent.create({ data: { id: spareAgentId, tenantId, name: `spare-${label}-${suffix}` } });

  const grantToken = generateAgentGrantToken();
  const grant = await prisma.agentUserGrant.create({
    data: {
      tenantId,
      userId: reviewer.userId,
      membershipId: reviewer.membershipId,
      agentId,
      tokenPrefix: grantToken.tokenPrefix,
      tokenHash: grantToken.tokenHash,
    },
  });

  const toolCallIds: string[] = [];
  const approvalIds: string[] = [];
  for (let i = 0; i < toolCallCount; i++) {
    const args = { messageId: `msg-${label}-${i}`, to: [`someone-${label}@example.test`] };
    const argsHash = hashArgs(args);
    const call = await prisma.toolCall.create({
      data: {
        tenantId,
        agentId,
        // Someone other than the REVIEWER, who may not decide their own admin-imposed Ask.
        userId: viewer.userId,
        toolId: "gmail.forward",
        actionId: "gmail.forward",
        intent: `secret intent ${label} ${suffix}`,
        args,
        argsHash,
        status: "APPROVAL_PENDING",
      },
    });
    const approval = await prisma.approval.create({
      data: {
        tenantId,
        agentId,
        toolCallId: call.id,
        toolId: "gmail.forward",
        kind: "PRE_EXECUTION",
        argsHash,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    toolCallIds.push(call.id);
    approvalIds.push(approval.id);
  }

  await prisma.policy.create({
    data: {
      tenantId,
      agentId,
      policyIdentifier,
      version: 1,
      name: `Policy ${policyIdentifier}`,
      schemaVersion: "2024-05-01",
      policyJson: policyDocument(tenantId, policyIdentifier, agentId),
    },
  });

  const connectionEmail = `mailbox-${label}-${suffix}@gmail.example.test`;
  const connection = await prisma.connection.create({
    data: {
      tenantId,
      userId: reviewer.userId,
      connectorId: "google",
      externalAccountId: `google-sub-${label}-${suffix}`,
      externalEmail: connectionEmail,
      grantedScopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    },
  });

  return {
    tenantId,
    tenantName,
    agentId,
    agentName,
    spareAgentId,
    toolCallIds,
    approvalIds,
    policyIdentifier,
    patId: pat.id,
    grantId: grant.id,
    grantToken: grantToken.token,
    connectionId: connection.id,
    connectionEmail,
    userIds: { admin: admin.userId, reviewer: reviewer.userId, viewer: viewer.userId },
    tokens: { admin: admin.token, reviewer: reviewer.token, viewer: viewer.token, pat: patToken },
  };
}

/** Deletes seeded tenants (cascading to their rows), their users and their audit logs. */
export async function cleanupTenants(prisma: PrismaClient, tenantIds: string[]): Promise<void> {
  const memberships = await prisma.tenantMembership.findMany({
    where: { tenantId: { in: tenantIds } },
    select: { userId: true },
  });
  await prisma.auditLog.deleteMany({ where: { tenantId: { in: tenantIds } } });
  // Policies reference agents without a cascade, so remove them before the tenant.
  await prisma.policy.deleteMany({ where: { tenantId: { in: tenantIds } } });
  // Grid cells have no relation to Tenant, so the tenant delete does not cascade to them.
  await prisma.ruleGridCell.deleteMany({ where: { tenantId: { in: tenantIds } } });
  // Rate-limit rows have no relation either (limits/rateLimit.ts).
  await prisma.toolCallRateLimit.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.portalUser.deleteMany({ where: { id: { in: memberships.map((m) => m.userId) } } });
}
