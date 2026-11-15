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
//
// /link and /link/callback are the same kind of navigation for "Sign in with Slack" (src/slack/
// link.ts): any signed-in member links their own Slack account, with the gp_slack_link cookie
// binding the state; the callback lands on /settings?slack=linked or ?slack_link_error=<code>.
// DELETE /link unlinks the caller. ADMINs list every link (/links) and can remove one.
import express, { type Request, type Response } from "express";
import { MembershipRole, type SlackInstallation, type SlackUserLink } from "@prisma/client";
import { z } from "zod";

import { SLACK_CALLBACK_PATH, SLACK_LINK_CALLBACK_PATH, getConfig } from "../../config";
import { HttpError } from "../../lib/errors";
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
import {
  SLACK_LINK_STATE_TTL_MS,
  SlackLinkError,
  completeSlackLink,
  getSlackLink,
  listSlackLinks,
  removeSlackLink,
  startSlackLink,
  unlinkSlackUser,
  type SlackLinkCallbackQuery,
} from "../../slack/link";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../../services/auditLog";
import { buildPortalCookieOptions, isSecureCookieRequest, readCookie } from "../../utils/sessionCookie";

export const SLACK_STATE_COOKIE = "gp_slack_oauth";
export const SLACK_LINK_STATE_COOKIE = "gp_slack_link";

const router = express.Router();

// The install is the tenant's, made by a signed-in ADMIN.
const signedInAdmin = requireTenantRole("ADMIN", { actors: ["session"] });
// Managing it: an ADMIN session or the root token. PATs are for CLI agent setup.
const admin = requireTenantRole("ADMIN", { actors: ["root", "session"] });
// A link is the signed-in member's own Slack account: any role, but only a session.
const signedInMember = requireTenantRole("VIEWER", { actors: ["session"] });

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

function stateCookieOptions(req: Request, path = SLACK_CALLBACK_PATH, ttlMs = SLACK_STATE_TTL_MS) {
  return {
    ...buildPortalCookieOptions({
      httpOnly: true,
      secure: isSecureCookieRequest(req, getConfig().cookieSecure),
      expiresAt: new Date(Date.now() + ttlMs),
    }),
    path,
  };
}

const linkCookieOptions = (req: Request) => stateCookieOptions(req, SLACK_LINK_CALLBACK_PATH, SLACK_LINK_STATE_TTL_MS);

function linkJson(link: SlackUserLink | null) {
  return link
    ? {
        slack_user_id: link.slackUserId,
        slack_team_id: link.slackTeamId,
        slack_name: link.slackName,
        linked_at: link.linkedAt.toISOString(),
      }
    : null;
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
    const slack = getConfig().slack;
    const installation = await getSlackInstallation(tenant.id);
    const session = tenant.actor.kind === "session";
    const link = session && installation ? await getSlackLink(tenant.id, tenant.actor.userId!) : null;
    res.json({
      configured: slack !== null,
      mode: slack?.mode ?? null,
      scopes: SLACK_BOT_SCOPES,
      // Whether this caller may install, pick the channel and uninstall (the web UI hides those otherwise).
      can_manage: tenant.role === MembershipRole.ADMIN,
      installed: installation !== null,
      installation: installationJson(installation),
      // Linking needs a signed-in user (not the root token or a PAT) and an installed workspace.
      can_link: slack !== null && installation !== null && session,
      link: linkJson(link),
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

router.get(
  "/v1/dashboard/slack/link",
  authenticateRootAdmin,
  signedInMember,
  asyncHandler(async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { url, state } = await startSlackLink({ tenantId: tenantOf(req).id, userId: userIdOf(req) });
      res.cookie(SLACK_LINK_STATE_COOKIE, state, linkCookieOptions(req));
      res.redirect(302, url);
    } catch (error) {
      if (!(error instanceof SlackLinkError)) throw error;
      res.redirect(302, settingsRedirect({ slack_link_error: error.code }));
    }
  }),
);

router.get(
  SLACK_LINK_CALLBACK_PATH,
  authenticateRootAdmin,
  signedInMember,
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const userId = userIdOf(req);
    const query: SlackLinkCallbackQuery = {
      code: stringParam(req.query.code),
      state: stringParam(req.query.state),
      error: stringParam(req.query.error),
    };
    const boundState = readCookie(req, SLACK_LINK_STATE_COOKIE);
    res.set("Cache-Control", "no-store");
    // One attempt per cookie, whatever the outcome.
    const { maxAge: _maxAge, expires: _expires, ...clearOptions } = linkCookieOptions(req);
    res.clearCookie(SLACK_LINK_STATE_COOKIE, clearOptions);

    try {
      const link = await completeSlackLink({ tenantId: tenant.id, userId, query, boundState, log: req.log });
      logAuditEventAsync(
        AUDIT_EVENTS.SLACK_USER_LINKED,
        {
          tenantId: tenant.id,
          userId,
          success: true,
          metadata: { linkId: link.id, slackUserId: link.slackUserId, slackTeamId: link.slackTeamId },
        },
        extractAuditContext(req),
      );
      res.redirect(302, settingsRedirect({ slack: "linked" }));
    } catch (error) {
      if (!(error instanceof SlackLinkError)) throw error;
      req.log.warn({ code: error.code, status: error.status, reason: error.message }, "Slack link refused");
      logAuditEventAsync(
        AUDIT_EVENTS.SLACK_USER_LINKED,
        { tenantId: tenant.id, userId, success: false, errorCode: error.code },
        extractAuditContext(req),
      );
      res.redirect(302, settingsRedirect({ slack_link_error: error.code }));
    }
  }),
);

router.delete(
  "/v1/dashboard/slack/link",
  authenticateRootAdmin,
  signedInMember,
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const userId = userIdOf(req);
    const removed = await unlinkSlackUser(tenant.id, userId);
    if (removed) {
      logAuditEventAsync(
        AUDIT_EVENTS.SLACK_USER_UNLINKED,
        {
          tenantId: tenant.id,
          userId,
          success: true,
          metadata: { linkId: removed.id, slackUserId: removed.slackUserId, portalUserId: userId },
        },
        extractAuditContext(req),
      );
    }
    res.json({ unlinked: removed !== null });
  }),
);

router.get(
  "/v1/dashboard/slack/links",
  authenticateRootAdmin,
  admin,
  asyncHandler(async (req, res) => {
    const links = await listSlackLinks(tenantOf(req).id);
    res.json({
      links: links.map((link) => ({
        id: link.id,
        ...linkJson(link),
        portal_user_id: link.portalUserId,
        email: link.membership.user.email,
        display_name: link.membership.user.displayName,
        role: link.membership.role,
      })),
    });
  }),
);

router.delete(
  "/v1/dashboard/slack/links/:linkId",
  authenticateRootAdmin,
  admin,
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const removed = await removeSlackLink(tenant.id, req.params.linkId);
    if (!removed) {
      throw new HttpError(404, "slack_link_not_found", "No such Slack link in this workspace.");
    }
    logAuditEventAsync(
      AUDIT_EVENTS.SLACK_USER_UNLINKED,
      {
        tenantId: tenant.id,
        userId: tenant.actor.userId,
        success: true,
        metadata: { linkId: removed.id, slackUserId: removed.slackUserId, portalUserId: removed.portalUserId },
      },
      extractAuditContext(req),
    );
    res.json({ removed: true });
  }),
);

export { router as dashboardSlackRoutes };
