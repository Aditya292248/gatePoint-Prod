/**
 * Linking a signed-in member's Slack identity, with "Sign in with Slack" (OpenID Connect), so
 * clicks on Slack approval cards can be mapped to a Gatepoint user and role (resolveSlackActor).
 *
 * Any signed-in member starts it: a one-time state is stored (OAuthState, connectorId
 * "slack_link", bound to the tenant and user, with the OIDC nonce) and also set in an HttpOnly
 * cookie scoped to the callback, like the install flow (install.ts). The callback consumes the
 * state, exchanges the code for an ID token and verifies it: Slack's signature (its JWKS),
 * issuer, audience, expiry and the nonce. The token's https://slack.com/team_id must be the
 * tenant's installed workspace, so a Slack account from another workspace can never act here.
 * Only then is the link stored.
 *
 * Users are matched only by the verified Slack user id, never by name or email: the `profile`
 * scope gives a display name, which is kept for the UI and nothing else. The ID token and the
 * code are never logged or stored.
 */
import { createHash, randomBytes } from "crypto";
import { Prisma, type MembershipRole, type SlackUserLink } from "@prisma/client";
import { errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";

import { getConfig, type SlackConfig } from "../config";
import { logger as defaultLogger, type Logger } from "../lib/logger";
import { prisma } from "../prisma";
import { constantTimeCompare } from "../utils/security";
import { SLACK_CLAIMS, SLACK_OIDC_ISSUER, SlackApiError, slackApi } from "./api";

/** OAuthState.connectorId for link attempts; the install callback refuses these states, and this one the install's. */
export const SLACK_LINK_CONNECTOR_ID = "slack_link";

/** Identity only: no Slack API access is requested, and `email` is not needed. */
export const SLACK_LINK_SCOPES = Object.freeze(["openid", "profile"]);

/** How long a "Link my Slack account" click stays valid. */
export const SLACK_LINK_STATE_TTL_MS = 10 * 60 * 1000;

const CLOCK_TOLERANCE_SECONDS = 60;

export type SlackLinkErrorCode =
  | "not_configured"
  | "not_installed"
  | "invalid_state"
  | "state_expired"
  | "access_denied"
  | "slack_error"
  | "token_exchange_failed"
  | "invalid_id_token"
  | "wrong_workspace"
  | "already_linked";

/**
 * Why a link did not complete. The routes send the browser back to the web app with
 * `?slack_link_error=<code>`; nothing was stored. `status` is the HTTP status the failure
 * stands for (409 for a Slack account linked to someone else). Messages never contain tokens.
 */
export class SlackLinkError extends Error {
  readonly status: number;

  constructor(
    readonly code: SlackLinkErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SlackLinkError";
    this.status = code === "already_linked" ? 409 : code === "not_configured" ? 503 : 400;
  }
}

/** A verified Sign in with Slack identity. */
export interface SlackIdentity {
  userId: string;
  teamId: string;
  name: string | null;
}

const hashState = (state: string) => createHash("sha256").update(state).digest("hex");

function requireSlackConfig(): SlackConfig {
  const slack = getConfig().slack;
  if (!slack) {
    throw new SlackLinkError("not_configured", "Slack is not configured on this gateway.");
  }
  return slack;
}

async function installedTeamIdOrNull(tenantId: string): Promise<string | null> {
  const installation = await prisma.slackInstallation.findUnique({ where: { tenantId }, select: { teamId: true } });
  return installation?.teamId ?? null;
}

/** The tenant's installed workspace id, or SlackLinkError not_installed. */
async function installedTeamId(tenantId: string): Promise<string> {
  const teamId = await installedTeamIdOrNull(tenantId);
  if (!teamId) {
    throw new SlackLinkError("not_installed", "Slack is not installed for this workspace.");
  }
  return teamId;
}

/**
 * Starts a link for a signed-in member: stores a one-time state (with the nonce the ID token
 * must carry) bound to the tenant and user, and returns it with Slack's authorization URL. The
 * caller binds the state to the browser (the callback cookie) and passes it back as `boundState`.
 */
export async function startSlackLink(input: { tenantId: string; userId: string }): Promise<{
  url: string;
  state: string;
}> {
  const slack = requireSlackConfig();
  const teamId = await installedTeamId(input.tenantId);
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const now = Date.now();

  await prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
  await prisma.oAuthState.create({
    data: {
      stateHash: hashState(state),
      tenantId: input.tenantId,
      userId: input.userId,
      connectorId: SLACK_LINK_CONNECTOR_ID,
      // Sign in with Slack has no PKCE (the client secret authenticates the code exchange), so
      // this column holds the OIDC nonce instead: like a verifier, useless without the code.
      codeVerifier: nonce,
      createdAt: new Date(now),
      expiresAt: new Date(now + SLACK_LINK_STATE_TTL_MS),
    },
  });

  const url = slackApi(slack).oidcAuthorizeUrl({ state, nonce, scopes: SLACK_LINK_SCOPES, teamId });
  return { url, state };
}

/**
 * Checks that this browser started the attempt (`boundState`, from the callback cookie), then
 * deletes the state row (so it works once, even for a failing attempt), checks it was issued to
 * this tenant and user for a link, and has not expired. Returns the nonce.
 */
async function consumeState(
  state: string | undefined,
  boundState: string | undefined,
  tenantId: string,
  userId: string,
): Promise<string> {
  if (!state || state.length > 256) {
    throw new SlackLinkError("invalid_state", "The link state is missing.");
  }
  if (!boundState || !constantTimeCompare(boundState, state)) {
    throw new SlackLinkError("invalid_state", "The link was not started in this browser session.");
  }

  const stateHash = hashState(state);
  const row = await prisma.oAuthState.findUnique({ where: { stateHash } });
  // deleteMany's count tells whether this request removed it; a concurrent replay gets 0.
  const { count } = row ? await prisma.oAuthState.deleteMany({ where: { stateHash } }) : { count: 0 };
  if (!row || count === 0) {
    throw new SlackLinkError("invalid_state", "The link state is unknown or was already used.");
  }
  if (row.connectorId !== SLACK_LINK_CONNECTOR_ID || row.tenantId !== tenantId || row.userId !== userId) {
    throw new SlackLinkError("invalid_state", "The link state was issued to a different session.");
  }
  if (row.expiresAt.getTime() <= Date.now()) {
    throw new SlackLinkError("state_expired", "The link took too long; start again.");
  }
  return row.codeVerifier;
}

const idTokenClaimsSchema = z.object({
  sub: z.string().min(1).max(64),
  nonce: z.string().min(1),
  aud: z.union([z.string(), z.array(z.string())]),
  azp: z.string().optional(),
  name: z.string().max(256).optional(),
  [SLACK_CLAIMS.userId]: z.string().regex(/^[UW][A-Z0-9]{2,62}$/),
  [SLACK_CLAIMS.teamId]: z.string().regex(/^[TE][A-Z0-9]{2,62}$/),
});

/**
 * Verifies a Sign in with Slack ID token: RS256 signature with one of Slack's keys, issuer,
 * audience (and azp when there are several), expiry, and that its nonce is the one this attempt
 * stored. Does not check the team: completeSlackLink compares it with the installation.
 */
export async function verifySlackIdToken(
  idToken: string,
  expected: { clientId: string; keys: JWTVerifyGetKey; nonce: string },
): Promise<SlackIdentity> {
  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(idToken, expected.keys, {
      issuer: SLACK_OIDC_ISSUER,
      audience: expected.clientId,
      algorithms: ["RS256"],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ["exp", "iat", "sub"],
    }));
  } catch (error) {
    const reason = error instanceof joseErrors.JOSEError ? error.code : "unknown";
    throw new SlackLinkError("invalid_id_token", `Slack's ID token did not verify (${reason}).`);
  }

  const claims = idTokenClaimsSchema.safeParse(payload);
  if (!claims.success) {
    throw new SlackLinkError("invalid_id_token", "Slack's ID token is missing required claims.");
  }
  const { sub, nonce, aud, azp, name } = claims.data;
  const userId = claims.data[SLACK_CLAIMS.userId] as string;
  const teamId = claims.data[SLACK_CLAIMS.teamId] as string;
  if (Array.isArray(aud) && aud.length > 1 && azp !== expected.clientId) {
    throw new SlackLinkError("invalid_id_token", "The ID token was issued to a different client.");
  }
  if (!constantTimeCompare(nonce, expected.nonce)) {
    throw new SlackLinkError("invalid_id_token", "The ID token's nonce does not match this link attempt.");
  }
  if (sub !== userId) {
    throw new SlackLinkError("invalid_id_token", "The ID token's subject is not its Slack user.");
  }
  return { userId, teamId, name: name?.trim() || null };
}

export interface SlackLinkCallbackQuery {
  code?: string;
  state?: string;
  error?: string;
}

/** True for a unique-constraint violation (P2002). */
const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/**
 * Finishes a link (see the module comment). Throws SlackLinkError, with nothing stored, when
 * any step fails, including an ID token for another workspace (wrong_workspace) and a Slack
 * account already linked to another member of this tenant (already_linked, 409). Linking
 * another Slack account replaces the caller's previous link.
 */
export async function completeSlackLink(input: {
  tenantId: string;
  userId: string;
  query: SlackLinkCallbackQuery;
  boundState: string | undefined;
  log?: Logger;
}): Promise<SlackUserLink> {
  const slack = requireSlackConfig();
  const log = (input.log ?? defaultLogger).child({ component: "slack-link" });
  const nonce = await consumeState(input.query.state, input.boundState, input.tenantId, input.userId);

  if (input.query.error) {
    const code = input.query.error === "access_denied" ? "access_denied" : "slack_error";
    throw new SlackLinkError(code, `Slack returned an error: ${input.query.error.slice(0, 64)}.`);
  }
  if (!input.query.code) {
    throw new SlackLinkError("slack_error", "Slack's callback has no authorization code.");
  }

  const api = slackApi(slack);
  let idToken: string;
  try {
    idToken = await api.exchangeOidcCode(input.query.code);
  } catch (error) {
    const code = error instanceof SlackApiError ? error.code : "unknown";
    log.warn({ slackError: code }, "Slack openid.connect.token failed");
    throw new SlackLinkError("token_exchange_failed", `Slack's openid.connect.token failed (${code}).`);
  }

  const identity = await verifySlackIdToken(idToken, { clientId: slack.clientId, keys: api.oidcKeys(), nonce });

  // Checked against the installation as it is now, not when the link started.
  const teamId = await installedTeamId(input.tenantId);
  if (identity.teamId !== teamId) {
    log.warn(
      { tenantId: input.tenantId, tokenTeamId: identity.teamId, installedTeamId: teamId },
      "Slack link refused: the Slack account is in another workspace",
    );
    throw new SlackLinkError("wrong_workspace", "That Slack account is not in this workspace's Slack.");
  }

  const taken = await prisma.slackUserLink.findUnique({
    where: { tenantId_slackUserId: { tenantId: input.tenantId, slackUserId: identity.userId } },
  });
  if (taken && taken.portalUserId !== input.userId) {
    throw alreadyLinked();
  }

  let link: SlackUserLink;
  try {
    link = await prisma.slackUserLink.upsert({
      where: { tenantId_portalUserId: { tenantId: input.tenantId, portalUserId: input.userId } },
      create: {
        tenantId: input.tenantId,
        portalUserId: input.userId,
        slackTeamId: identity.teamId,
        slackUserId: identity.userId,
        slackName: identity.name,
      },
      update: {
        slackTeamId: identity.teamId,
        slackUserId: identity.userId,
        slackName: identity.name,
        // A different Slack account is a new link; the same one keeps its date.
        ...(taken ? {} : { linkedAt: new Date() }),
      },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Either another member linked this Slack account between the check and the write, or a
    // concurrent callback of this member's linked it first (then it is done).
    const row = await prisma.slackUserLink.findUnique({
      where: { tenantId_slackUserId: { tenantId: input.tenantId, slackUserId: identity.userId } },
    });
    if (row?.portalUserId !== input.userId) throw alreadyLinked();
    link = row;
  }

  // Slack may have been uninstalled or moved to another workspace while this ran; the cleanup
  // there can miss a row written after it, so check again and take the link back.
  if ((await installedTeamIdOrNull(input.tenantId)) !== link.slackTeamId) {
    await prisma.slackUserLink.deleteMany({ where: { id: link.id, tenantId: input.tenantId } });
    throw new SlackLinkError("wrong_workspace", "Slack was reinstalled in another workspace while linking.");
  }

  log.info(
    { tenantId: input.tenantId, portalUserId: input.userId, slackUserId: link.slackUserId, teamId: link.slackTeamId },
    "Slack user linked",
  );
  return link;
}

const alreadyLinked = () =>
  new SlackLinkError("already_linked", "That Slack account is already linked to another member of this workspace.");

/** The member's link in this tenant, or null. */
export function getSlackLink(tenantId: string, portalUserId: string): Promise<SlackUserLink | null> {
  return prisma.slackUserLink.findUnique({ where: { tenantId_portalUserId: { tenantId, portalUserId } } });
}

/** Removes the member's own link and returns it, or null when there was none. */
export async function unlinkSlackUser(tenantId: string, portalUserId: string): Promise<SlackUserLink | null> {
  const link = await getSlackLink(tenantId, portalUserId);
  if (!link) return null;
  const { count } = await prisma.slackUserLink.deleteMany({ where: { id: link.id, tenantId } });
  return count > 0 ? link : null;
}

export type SlackUserLinkWithUser = SlackUserLink & {
  membership: { role: MembershipRole; user: { email: string; displayName: string | null } };
};

/** Every link in the tenant, oldest first, with the member it belongs to (for ADMINs). */
export function listSlackLinks(tenantId: string): Promise<SlackUserLinkWithUser[]> {
  return prisma.slackUserLink.findMany({
    where: { tenantId },
    orderBy: { linkedAt: "asc" },
    include: { membership: { select: { role: true, user: { select: { email: true, displayName: true } } } } },
  });
}

/** Removes one link of this tenant. Resolves null when the tenant has no such link. */
export async function removeSlackLink(tenantId: string, linkId: string): Promise<SlackUserLink | null> {
  const link = await prisma.slackUserLink.findFirst({ where: { id: linkId, tenantId } });
  if (!link) return null;
  const { count } = await prisma.slackUserLink.deleteMany({ where: { id: link.id, tenantId } });
  return count > 0 ? link : null;
}

/** Who a Slack user is in Gatepoint: the linked member and their current role in the tenant. */
export interface SlackActor {
  portalUserId: string;
  role: MembershipRole;
}

/**
 * Maps a Slack user, as named by a verified request from Slack (team id and user id), to the
 * Gatepoint member who linked that account, with their role now. Null unless the tenant's Slack
 * installation is that team and the link was made in that team: a stale link from a previously
 * installed workspace, or a user from another workspace, resolves to nobody.
 */
export async function resolveSlackActor(
  tenantId: string,
  teamId: string,
  slackUserId: string,
): Promise<SlackActor | null> {
  const link = await prisma.slackUserLink.findUnique({
    where: { tenantId_slackUserId: { tenantId, slackUserId } },
    select: {
      slackTeamId: true,
      portalUserId: true,
      membership: { select: { role: true } },
      tenant: { select: { slackInstallation: { select: { teamId: true } } } },
    },
  });
  if (!link || link.slackTeamId !== teamId || link.tenant.slackInstallation?.teamId !== teamId) {
    return null;
  }
  return { portalUserId: link.portalUserId, role: link.membership.role };
}
