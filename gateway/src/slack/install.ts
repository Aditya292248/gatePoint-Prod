/**
 * Installing the Slack app in a tenant (one workspace per tenant), through Slack OAuth v2.
 *
 * A signed-in ADMIN starts the install: a one-time state is stored (OAuthState, connectorId
 * "slack", bound to the tenant and user) and also set in an HttpOnly cookie scoped to the
 * callback, so the callback only completes in the browser session that started it. The callback
 * consumes the state, exchanges the code for the bot token, stores the token in the credential
 * vault (ownerType "slack_installation", bound to the SlackInstallation row) and records the
 * workspace. The token is never logged, returned or kept anywhere else.
 *
 * Members' Slack links (link.ts) belong to the installed workspace: uninstalling deletes them,
 * and so does reinstalling into a different workspace.
 */
import { createHash, randomBytes } from "crypto";
import { Prisma, type SlackInstallation } from "@prisma/client";
import { z } from "zod";

import { getConfig, type SlackConfig } from "../config";
import { HttpError } from "../lib/errors";
import { logger as defaultLogger, type Logger } from "../lib/logger";
import { prisma } from "../prisma";
import { constantTimeCompare } from "../utils/security";
import { deleteCredential, getCredential, putCredential, type CredentialRef } from "../vault";
import { SlackApiError, slackApi, type SlackApi, type SlackChannel } from "./api";

/** OAuthState.connectorId for Slack installs (Gmail's is "gmail"; neither callback accepts the other's). */
export const SLACK_CONNECTOR_ID = "slack";

/**
 * Bot scopes requested on install: chat:write to post approval cards, channels:read to list
 * and check the channel they go to. Nothing that reads messages.
 */
export const SLACK_BOT_SCOPES = Object.freeze(["channels:read", "chat:write"]);

/** How long an install click stays valid. */
export const SLACK_STATE_TTL_MS = 10 * 60 * 1000;

/**
 * Approval channel ids. G... ids are legacy private channels, which the app cannot see without
 * groups:read (never requested), so they are refused up front.
 */
export const SLACK_CHANNEL_ID = /^C[A-Z0-9]{8,20}$/;

export type SlackInstallErrorCode =
  | "not_configured"
  | "vault_not_configured"
  | "invalid_state"
  | "state_expired"
  | "access_denied"
  | "slack_error"
  | "token_exchange_failed"
  | "scope_not_granted"
  | "workspace_in_use";

/**
 * Why an install did not complete. The routes send the browser back to the web app with
 * `?slack_error=<code>`; nothing was stored. Messages never contain tokens.
 */
export class SlackInstallError extends Error {
  constructor(
    readonly code: SlackInstallErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SlackInstallError";
  }
}

const hashState = (state: string) => createHash("sha256").update(state).digest("hex");

const credentialRef = (installation: Pick<SlackInstallation, "tenantId" | "id">): CredentialRef => ({
  tenantId: installation.tenantId,
  ownerType: "slack_installation",
  ownerId: installation.id,
});

/** What the vault holds for an installation. */
const vaultedBotTokenSchema = z.object({
  botToken: z.string().min(1),
  scope: z.string().optional(),
  botUserId: z.string().nullable().optional(),
});

/** The Slack config, or SlackInstallError when Slack or the vault is not set up. */
export function requireSlackInstallable(): SlackConfig {
  const config = getConfig();
  if (!config.slack) {
    throw new SlackInstallError(
      "not_configured",
      "Slack is not configured on this gateway: set SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and SLACK_SIGNING_SECRET.",
    );
  }
  if (!config.vault.configured) {
    throw new SlackInstallError(
      "vault_not_configured",
      "The credential vault has no key, so the bot token cannot be stored: set VAULT_KEK_V1.",
    );
  }
  return config.slack;
}

/** The Slack config, or 503 slack_not_configured (for the JSON routes). */
function requireSlackConfig(): SlackConfig {
  const slack = getConfig().slack;
  if (!slack) {
    throw new HttpError(503, "slack_not_configured", "Slack is not configured on this gateway.");
  }
  return slack;
}

/**
 * Starts an install for a signed-in ADMIN: stores a one-time state bound to the tenant and user
 * and returns it with Slack's authorization URL. The caller also binds the state to the browser
 * (the callback cookie) and passes it back to completeSlackInstall as `boundState`.
 */
export async function startSlackInstall(input: { tenantId: string; userId: string }): Promise<{
  url: string;
  state: string;
}> {
  const slack = requireSlackInstallable();
  const state = randomBytes(32).toString("base64url");
  const now = Date.now();

  // Abandoned flows leave rows behind; sweep the expired ones here rather than on a timer.
  await prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
  await prisma.oAuthState.create({
    data: {
      stateHash: hashState(state),
      tenantId: input.tenantId,
      userId: input.userId,
      connectorId: SLACK_CONNECTOR_ID,
      // Slack OAuth v2 for a confidential client has no PKCE: the client secret authenticates
      // the code exchange. The column is required, so it holds an empty string.
      codeVerifier: "",
      createdAt: new Date(now),
      expiresAt: new Date(now + SLACK_STATE_TTL_MS),
    },
  });

  return { url: slackApi(slack).authorizeUrl({ state, scopes: SLACK_BOT_SCOPES }), state };
}

/**
 * Deletes the state row (so it works once, even for a failing attempt), then checks it was
 * issued to this tenant and user, in this browser (`boundState`, from the callback cookie), and
 * has not expired.
 */
async function consumeState(
  state: string | undefined,
  boundState: string | undefined,
  tenantId: string,
  userId: string,
): Promise<void> {
  if (!state || state.length > 256) {
    throw new SlackInstallError("invalid_state", "The OAuth state is missing.");
  }

  const rows = await prisma.oAuthState.findMany({ where: { stateHash: hashState(state) }, take: 1 });
  const row = rows[0];
  // deleteMany's count tells whether this request removed it; a concurrent replay gets 0.
  const { count } = row ? await prisma.oAuthState.deleteMany({ where: { stateHash: row.stateHash } }) : { count: 0 };

  if (!row || count === 0) {
    throw new SlackInstallError("invalid_state", "The OAuth state is unknown or was already used.");
  }
  if (row.connectorId !== SLACK_CONNECTOR_ID || row.tenantId !== tenantId || row.userId !== userId) {
    throw new SlackInstallError("invalid_state", "The OAuth state was issued to a different session.");
  }
  if (!boundState || !constantTimeCompare(boundState, state)) {
    throw new SlackInstallError("invalid_state", "The install was not started in this browser session.");
  }
  if (row.expiresAt.getTime() <= Date.now()) {
    throw new SlackInstallError("state_expired", "The OAuth state has expired; start again.");
  }
}

export interface SlackCallbackQuery {
  code?: string;
  state?: string;
  error?: string;
}

export interface CompletedSlackInstall {
  installation: SlackInstallation;
  created: boolean;
}

/**
 * Finishes an install: validates the state, exchanges the code, checks the granted scopes,
 * then upserts the tenant's SlackInstallation and vaults its bot token. Throws
 * SlackInstallError, with nothing stored, when any step fails.
 */
export async function completeSlackInstall(input: {
  tenantId: string;
  userId: string;
  query: SlackCallbackQuery;
  boundState: string | undefined;
  log?: Logger;
}): Promise<CompletedSlackInstall> {
  const slack = requireSlackInstallable();
  const log = (input.log ?? defaultLogger).child({ component: "slack-install" });
  await consumeState(input.query.state, input.boundState, input.tenantId, input.userId);

  if (input.query.error) {
    const code = input.query.error === "access_denied" ? "access_denied" : "slack_error";
    throw new SlackInstallError(code, `Slack returned an error: ${input.query.error.slice(0, 64)}.`);
  }
  if (!input.query.code) {
    throw new SlackInstallError("slack_error", "Slack's callback has no authorization code.");
  }

  const api = slackApi(slack);
  let result;
  try {
    result = await api.exchangeCode(input.query.code);
  } catch (error) {
    const code = error instanceof SlackApiError ? error.code : "unknown";
    log.warn({ slackError: code }, "Slack code exchange failed");
    throw new SlackInstallError("token_exchange_failed", `Slack's oauth.v2.access failed (${code}).`);
  }

  const missing = SLACK_BOT_SCOPES.filter((scope) => !result.scopes.includes(scope));
  if (missing.length > 0) {
    await revokeQuietly(api, result.botToken, log);
    throw new SlackInstallError("scope_not_granted", `Slack did not grant ${missing.join(", ")}.`);
  }

  // One tenant per workspace. Slack gives every install of the app in a workspace the same bot
  // token, so this token is also the other tenant's: refuse without revoking it.
  const owner = await prisma.slackInstallation.findUnique({ where: { teamId: result.teamId } });
  if (owner && owner.tenantId !== input.tenantId) {
    log.warn({ teamId: result.teamId }, "Slack workspace is already installed by another tenant");
    throw workspaceInUse();
  }

  const existing = await prisma.slackInstallation.findUnique({ where: { tenantId: input.tenantId } });
  const previous = existing ? await readPreviousToken(existing, log) : null;
  let saved: CompletedSlackInstall;
  try {
    saved = await saveInstallation(api, log, existing, previous, {
      tenantId: input.tenantId,
      userId: input.userId,
      teamId: result.teamId,
      teamName: result.teamName,
      secret: { botToken: result.botToken, scope: result.scopes.join(","), botUserId: result.botUserId },
    });
  } catch (error) {
    // Nothing holds the token Slack just issued, so revoke it, unless it is still in use: Slack can
    // return the token this tenant already has, or (workspace_in_use) another tenant's.
    const inUse =
      (error instanceof SlackInstallError && error.code === "workspace_in_use") ||
      result.botToken === previous?.botToken;
    if (!inUse) {
      await revokeQuietly(api, result.botToken, log);
    }
    throw error;
  }
  log.info(
    {
      tenantId: input.tenantId,
      installationId: saved.installation.id,
      teamId: result.teamId,
      created: saved.created,
      scopes: result.scopes,
    },
    "Slack installation stored",
  );
  return saved;
}

type VaultedBotToken = z.infer<typeof vaultedBotTokenSchema>;

const workspaceInUse = () =>
  new SlackInstallError("workspace_in_use", "This Slack workspace is already connected to another Gatepoint tenant.");

/** True for a unique-constraint violation on `field` (Prisma reports the field or the index name). */
function isUniqueViolation(error: unknown, field: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return false;
  const target = error.meta?.target;
  const targets = Array.isArray(target) ? target.map(String) : typeof target === "string" ? [target] : [];
  return targets.some((name) => name === field || name.includes(`_${field}_`));
}

/**
 * Creates or replaces the tenant's installation. Another tenant installing the same workspace
 * at the same moment is reported as workspace_in_use.
 */
async function saveInstallation(
  api: SlackApi,
  log: Logger,
  existing: SlackInstallation | null,
  previous: VaultedBotToken | null,
  input: { tenantId: string; userId: string; teamId: string; teamName: string | null; secret: VaultedBotToken },
): Promise<CompletedSlackInstall> {
  try {
    if (existing) {
      return { installation: await replaceInstallation(api, log, existing, previous, input), created: false };
    }

    let installation: SlackInstallation;
    try {
      installation = await prisma.slackInstallation.create({
        data: {
          tenantId: input.tenantId,
          teamId: input.teamId,
          teamName: input.teamName,
          installedByUserId: input.userId,
        },
      });
    } catch (error) {
      // A concurrent install of the same tenant created the row first: replace it instead.
      if (isUniqueViolation(error, "tenantId")) {
        const row = await prisma.slackInstallation.findUniqueOrThrow({ where: { tenantId: input.tenantId } });
        const rowToken = await readPreviousToken(row, log);
        return { installation: await replaceInstallation(api, log, row, rowToken, input), created: false };
      }
      throw error;
    }

    try {
      await putCredential({ ...credentialRef(installation), secret: input.secret });
    } catch (error) {
      // No installation without its token.
      await prisma.slackInstallation.delete({ where: { id: installation.id } }).catch(() => undefined);
      throw error;
    }
    return { installation, created: true };
  } catch (error) {
    // Another tenant installed the same workspace between the check and the write.
    if (isUniqueViolation(error, "teamId")) throw workspaceInUse();
    throw error;
  }
}

/**
 * Reinstalling (a new token, or another workspace): replace the token first, so a failure leaves
 * the old token and row as they were. A different workspace's channel means nothing here, so the
 * channel is cleared. The old token is revoked when Slack issued a new one.
 */
async function replaceInstallation(
  api: SlackApi,
  log: Logger,
  existing: SlackInstallation,
  previous: VaultedBotToken | null,
  input: { userId: string; teamId: string; teamName: string | null; secret: VaultedBotToken },
): Promise<SlackInstallation> {
  await putCredential({ ...credentialRef(existing), secret: input.secret });
  let installation: SlackInstallation;
  try {
    const teamChanged = existing.teamId !== input.teamId;
    // Links made in the previous workspace name Slack users who cannot act in this one: they go in
    // the same transaction as the team change.
    const update = prisma.slackInstallation.update({
      where: { id: existing.id },
      data: {
        teamId: input.teamId,
        teamName: input.teamName,
        installedByUserId: input.userId,
        ...(teamChanged ? { channelId: null } : {}),
      },
    });
    installation = teamChanged
      ? (
          await prisma.$transaction([
            update,
            prisma.slackUserLink.deleteMany({
              where: { tenantId: existing.tenantId, slackTeamId: { not: input.teamId } },
            }),
          ])
        )[0]
      : await update;
  } catch (error) {
    // Keep the row and its token together: put the old token back.
    if (previous) {
      await putCredential({ ...credentialRef(existing), secret: previous }).catch(() => undefined);
    }
    throw error;
  }
  if (previous && previous.botToken !== input.secret.botToken) {
    await revokeQuietly(api, previous.botToken, log);
  }
  return installation;
}

/** Revokes a token at Slack. Best effort: returns false (and logs why) on any failure. */
async function revokeQuietly(api: SlackApi, token: string, log: Logger): Promise<boolean> {
  try {
    return await api.revokeToken(token);
  } catch (error) {
    log.warn({ slackError: error instanceof SlackApiError ? error.code : "unknown" }, "Slack token revocation failed");
    return false;
  }
}

/**
 * The token a reinstall replaces, so it can be revoked afterwards. A credential that cannot be
 * read (say, its KEK is gone) is logged: the old token then stays valid at Slack.
 */
async function readPreviousToken(installation: SlackInstallation, log: Logger): Promise<VaultedBotToken | null> {
  try {
    return await readBotToken(installation);
  } catch (error) {
    log.warn(
      { installationId: installation.id, err: error instanceof Error ? error.name : "unknown" },
      "Could not read the previous Slack bot token, so it was not revoked",
    );
    return null;
  }
}

/** The installation's vaulted bot token, or null when the vault has none. */
async function readBotToken(installation: SlackInstallation): Promise<z.infer<typeof vaultedBotTokenSchema> | null> {
  const parsed = vaultedBotTokenSchema.safeParse(await getCredential(credentialRef(installation)));
  return parsed.success ? parsed.data : null;
}

/** The tenant's installation, or null. */
export function getSlackInstallation(tenantId: string): Promise<SlackInstallation | null> {
  return prisma.slackInstallation.findUnique({ where: { tenantId } });
}

/** The tenant's installation, or 404 slack_not_installed. */
export async function requireSlackInstallation(tenantId: string): Promise<SlackInstallation> {
  const installation = await getSlackInstallation(tenantId);
  if (!installation) {
    throw new HttpError(404, "slack_not_installed", "Slack is not installed for this tenant.");
  }
  return installation;
}

/** Runs `fn` with the installation's bot token, turning Slack and vault failures into HttpErrors. */
async function withBotToken<T>(
  installation: SlackInstallation,
  fn: (api: SlackApi, token: string) => Promise<T>,
): Promise<T> {
  const api = slackApi(requireSlackConfig());
  const stored = await readBotToken(installation);
  if (!stored) {
    throw new HttpError(409, "slack_reinstall_required", "The Slack bot token is missing; install Slack again.");
  }
  try {
    return await fn(api, stored.botToken);
  } catch (error) {
    if (!(error instanceof SlackApiError)) throw error;
    if (["invalid_auth", "token_revoked", "account_inactive", "not_authed"].includes(error.code)) {
      throw new HttpError(
        409,
        "slack_reinstall_required",
        "Slack no longer accepts the bot token; install Slack again.",
      );
    }
    if (error.code === "missing_scope") {
      throw new HttpError(409, "slack_reinstall_required", "The Slack app is missing a scope; install Slack again.");
    }
    throw new HttpError(502, "slack_unavailable", `Slack could not be reached (${error.code}).`);
  }
}

/** Public channels the bot can see, for picking the approval channel. */
export function listSlackChannels(installation: SlackInstallation): Promise<SlackChannel[]> {
  return withBotToken(installation, (api, token) => api.listChannels(token));
}

/**
 * Sets the channel approval cards go to, after checking with Slack that it exists and is not
 * archived. 400 invalid_channel otherwise.
 */
export async function setSlackChannel(
  installation: SlackInstallation,
  channelId: string,
): Promise<{ installation: SlackInstallation; channel: SlackChannel }> {
  const channel = await withBotToken(installation, async (api, token) => {
    try {
      return await api.getChannel(token, channelId);
    } catch (error) {
      // A private channel: reading it needs a scope the app never asks for, so a reinstall would
      // not help. Treat it like any other channel the app cannot see.
      if (error instanceof SlackApiError && error.code === "missing_scope") return null;
      throw error;
    }
  });
  if (!channel) {
    throw new HttpError(400, "invalid_channel", "Slack has no such channel, or the app cannot see it.");
  }
  if (channel.isArchived) {
    throw new HttpError(400, "invalid_channel", "That Slack channel is archived.");
  }
  const updated = await prisma.slackInstallation.update({ where: { id: installation.id }, data: { channelId } });
  return { installation: updated, channel };
}

/**
 * Uninstalls: revokes the bot token at Slack (best effort, so a Slack outage cannot keep a token
 * in the vault), deletes the vaulted token and the installation row.
 */
export async function uninstallSlack(
  installation: SlackInstallation,
  log: Logger = defaultLogger,
): Promise<{ upstreamRevoked: boolean }> {
  const child = log.child({ component: "slack-install", installationId: installation.id });
  const ref = credentialRef(installation);
  let upstreamRevoked = false;

  const slack = getConfig().slack;
  try {
    const stored = await readBotToken(installation);
    if (stored && slack) {
      upstreamRevoked = await revokeQuietly(slackApi(slack), stored.botToken, child);
    }
  } catch (error) {
    // An undecryptable credential is deleted below all the same.
    child.warn({ err: error instanceof Error ? error.name : "unknown" }, "Could not read the bot token to revoke it");
  }

  await deleteCredential(ref);
  // Members link again after a reinstall (the workspace installed next may be another one), so the
  // links go with the row, in one transaction.
  await prisma.$transaction([
    prisma.slackUserLink.deleteMany({ where: { tenantId: installation.tenantId } }),
    prisma.slackInstallation.deleteMany({ where: { id: installation.id, tenantId: installation.tenantId } }),
  ]);
  return { upstreamRevoked };
}
