// /v1/dashboard/slack: the tenant's Slack app install (src/slack). Never returns the bot token.
//
// /install and /callback are browser navigations, not XHR: the Settings page assigns
// window.location to /install, which answers 302 to Slack's approval screen (or, in
// CONNECTOR_MODE=fake, straight back to /callback); Slack sends the browser to /callback, which
// answers 302 to WEB_APP_URL/settings?slack=installed, or ?slack_error=<code> when nothing was
// stored. Both need a signed-in ADMIN (the root token and PATs have no browser session, and the
// install records who made it); without one they answer 401/403 JSON like every dashboard route.
//
// /install also sets gp_slack_oauth, an HttpOnly cookie holding the state, scoped to the
// callback path: the callback refuses a state that did not come with it, so an install link
// cannot be completed from another browser.
import express, { type Request, type Response } from "express";
import { MembershipRole, type SlackInstallation } from "@prisma/client";
import { z } from "zod";

import { SLACK_CALLBACK_PATH, getConfig } from "../../config";
import { providerConfig } from "../../providers/credentials";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import {
  SLACK_BOT_SCOPES,
  SLACK_CHANNEL_ID,
  SLACK_STATE_TTL_MS,
  SlackInstallError,
  completeSlackInstall,
  getSlackInstallation,
  listSlackChannels,
  requireSlackInstallation,
  setSlackChannel,
  startSlackInstall,
  uninstallSlack,
  type SlackCallbackQuery,
} from "../../slack/install";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../../services/auditLog";
import { buildPortalCookieOptions, isSecureCookieRequest, readCookie } from "../../utils/sessionCookie";

export const SLACK_STATE_COOKIE = "gp_slack_oauth";

const router = express.Router();

// The install is the tenant's, made by a signed-in ADMIN.
const signedInAdmin = requireTenantRole("ADMIN", { actors: ["session"] });
// Managing it: an ADMIN session or the root token. PATs are for CLI agent setup.
const admin = requireTenantRole("ADMIN", { actors: ["root", "session"] });

function userIdOf(req: Request): string {
  const { actor } = tenantOf(req);
  if (actor.kind === "root") {
    throw new Error("signedInAdmin must run before this handler.");
  }
  return actor.userId;
}

function stringParam(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** WEB_APP_URL/settings with `params` in its query. */
function settingsRedirect(params: Record<string, string>): string {
  const url = new URL(`${getConfig().webAppUrl}/settings`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.href;
}

function stateCookieOptions(req: Request) {
  return {
    ...buildPortalCookieOptions({
      httpOnly: true,
      secure: isSecureCookieRequest(req, getConfig().cookieSecure),
      expiresAt: new Date(Date.now() + SLACK_STATE_TTL_MS),
    }),
    path: SLACK_CALLBACK_PATH,
  };
}

function installationJson(installation: SlackInstallation | null) {
  return installation
    ? {
        team_id: installation.teamId,
        team_name: installation.teamName,
        channel_id: installation.channelId,
        installed_by_user_id: installation.installedByUserId,
        created_at: installation.createdAt.toISOString(),
        updated_at: installation.updatedAt.toISOString(),
      }
    : null;
}

router.get(
  "/v1/dashboard/slack",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const slack = providerConfig("slack");
    const installation = await getSlackInstallation(tenant.id);
    res.json({
      configured: slack !== null,
      mode: slack?.mode ?? null,
      scopes: SLACK_BOT_SCOPES,
      // Whether this caller may install, pick the channel and uninstall (the web UI hides those otherwise).
      can_manage: tenant.role === MembershipRole.ADMIN,
      installed: installation !== null,
      installation: installationJson(installation),
    });
  }),
);

router.get(
  "/v1/dashboard/slack/install",
  authenticateRootAdmin,
  signedInAdmin,
  asyncHandler(async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { url, state } = await startSlackInstall({ tenantId: tenantOf(req).id, userId: userIdOf(req) });
      res.cookie(SLACK_STATE_COOKIE, state, stateCookieOptions(req));
      res.redirect(302, url);
    } catch (error) {
      if (!(error instanceof SlackInstallError)) throw error;
      res.redirect(302, settingsRedirect({ slack_error: error.code }));
    }
  }),
);

router.get(
  SLACK_CALLBACK_PATH,
  authenticateRootAdmin,
  signedInAdmin,
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const userId = userIdOf(req);
    const query: SlackCallbackQuery = {
      code: stringParam(req.query.code),
      state: stringParam(req.query.state),
      error: stringParam(req.query.error),
    };
    const boundState = readCookie(req, SLACK_STATE_COOKIE);
    res.set("Cache-Control", "no-store");
    // One attempt per cookie, whatever the outcome.
    const { maxAge: _maxAge, expires: _expires, ...clearOptions } = stateCookieOptions(req);
    res.clearCookie(SLACK_STATE_COOKIE, clearOptions);

    try {
      const { installation, created } = await completeSlackInstall({
        tenantId: tenant.id,
        userId,
        query,
        boundState,
        log: req.log,
      });
      logAuditEventAsync(
        AUDIT_EVENTS.SLACK_INSTALLED,
        {
          tenantId: tenant.id,
          userId,
          success: true,
          metadata: {
            installationId: installation.id,
            teamId: installation.teamId,
            teamName: installation.teamName,
            reinstalled: !created,
          },
        },
        extractAuditContext(req),
      );
      res.redirect(302, settingsRedirect({ slack: "installed" }));
    } catch (error) {
      if (!(error instanceof SlackInstallError)) throw error;
      req.log.warn({ code: error.code, reason: error.message }, "Slack install refused");
      logAuditEventAsync(
        AUDIT_EVENTS.SLACK_INSTALLED,
        { tenantId: tenant.id, userId, success: false, errorCode: error.code },
        extractAuditContext(req),
      );
      res.redirect(302, settingsRedirect({ slack_error: error.code }));
    }
  }),
);

router.get(
  "/v1/dashboard/slack/channels",
  authenticateRootAdmin,
  admin,
  asyncHandler(async (req, res) => {
    const installation = await requireSlackInstallation(tenantOf(req).id);
    const channels = await listSlackChannels(installation);
    res.json({
      channels: channels.map((channel) => ({
        id: channel.id,
        name: channel.name,
        is_private: channel.isPrivate,
        is_member: channel.isMember,
      })),
    });
  }),
);

const channelBodySchema = z.object({ channel_id: z.string().regex(SLACK_CHANNEL_ID, "Not a Slack channel id.") });

router.put(
  "/v1/dashboard/slack/channel",
  authenticateRootAdmin,
  admin,
  asyncHandler(async (req: Request, res: Response) => {
    const tenant = tenantOf(req);
    const { channel_id: channelId } = channelBodySchema.parse(req.body);
    const current = await requireSlackInstallation(tenant.id);
    const { installation, channel } = await setSlackChannel(current, channelId);

    logAuditEventAsync(
      AUDIT_EVENTS.SLACK_CHANNEL_SET,
      {
        tenantId: tenant.id,
        userId: tenant.actor.userId,
        success: true,
        metadata: { installationId: installation.id, channelId, previousChannelId: current.channelId },
      },
      extractAuditContext(req),
    );

    res.json({
      installation: installationJson(installation),
      channel: { id: channel.id, name: channel.name, is_private: channel.isPrivate, is_member: channel.isMember },
    });
  }),
);

router.delete(
  "/v1/dashboard/slack",
  authenticateRootAdmin,
  admin,
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const installation = await requireSlackInstallation(tenant.id);
    const { upstreamRevoked } = await uninstallSlack(installation, req.log);

    logAuditEventAsync(
      AUDIT_EVENTS.SLACK_UNINSTALLED,
      {
        tenantId: tenant.id,
        userId: tenant.actor.userId,
        success: true,
        metadata: { installationId: installation.id, teamId: installation.teamId, upstreamRevoked },
      },
      extractAuditContext(req),
    );

    res.json({ uninstalled: true, upstream_revoked: upstreamRevoked });
  }),
);

export { router as dashboardSlackRoutes };
