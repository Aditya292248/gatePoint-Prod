// The tenant's Slack app install (gateway /v1/dashboard/slack). Install itself is a browser
// navigation to slackInstallUrl(), not a fetch: the gateway redirects to Slack and back to
// /settings?slack=installed or ?slack_error=<code>.
import { API_BASE_URL } from '../config';
import { csrfHeaders } from '../utils/adminToken';

export type SlackInstallation = {
  team_id: string;
  team_name: string | null;
  channel_id: string | null;
  installed_by_user_id: string;
  created_at: string;
  updated_at: string;
};

/** The signed-in member's own Slack account, proven with Sign in with Slack. */
export type SlackLink = {
  slack_user_id: string;
  slack_team_id: string;
  slack_name: string | null;
  linked_at: string;
};

export type SlackStatus = {
  configured: boolean;
  mode: 'real' | 'fake' | null;
  scopes: string[];
  can_manage: boolean;
  installed: boolean;
  installation: SlackInstallation | null;
  /** Whether this caller can link their Slack account (signed in, and the workspace has Slack installed). */
  can_link: boolean;
  link: SlackLink | null;
};

export type SlackChannel = { id: string; name: string; is_private: boolean; is_member: boolean };

/** A gateway error, with its code (e.g. slack_reinstall_required) and message. */
export class SlackApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SlackApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...csrfHeaders(init.method), ...init.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = body?.error ?? {};
    throw new SlackApiError(
      response.status,
      typeof error.code === 'string' ? error.code : 'request_failed',
      typeof error.message === 'string' ? error.message : `Request failed (${response.status}).`,
    );
  }
  return body as T;
}

export const slackApi = {
  getStatus: () => request<SlackStatus>('/v1/dashboard/slack'),
  listChannels: () => request<{ channels: SlackChannel[] }>('/v1/dashboard/slack/channels'),
  setChannel: (channelId: string) =>
    request<{ installation: SlackInstallation; channel: SlackChannel }>('/v1/dashboard/slack/channel', {
      method: 'PUT',
      body: JSON.stringify({ channel_id: channelId }),
    }),
  uninstall: () =>
    request<{ uninstalled: boolean; upstream_revoked: boolean }>('/v1/dashboard/slack', { method: 'DELETE' }),
  unlink: () => request<{ unlinked: boolean }>('/v1/dashboard/slack/link', { method: 'DELETE' }),
};

export const slackInstallUrl = () => `${API_BASE_URL}/v1/dashboard/slack/install`;

/** "Link my Slack account": a navigation; the gateway comes back to /settings?slack=linked or ?slack_link_error=<code>. */
export const slackLinkUrl = () => `${API_BASE_URL}/v1/dashboard/slack/link`;

/** What to tell the user for the link callback's ?slack_link_error=<code>. */
export function slackLinkErrorMessage(code: string): string {
  switch (code) {
    case 'access_denied':
      return 'Linking your Slack account was cancelled.';
    case 'invalid_state':
    case 'state_expired':
      return 'That Slack sign-in expired or was opened in another browser. Start again.';
    case 'wrong_workspace':
      return "That Slack account is in a different Slack workspace than the one connected here. Sign in to this workspace's Slack.";
    case 'already_linked':
      return 'That Slack account is already linked to another member of this workspace. Ask an admin to remove that link first.';
    case 'not_installed':
      return 'Slack is not connected to this workspace yet. Ask a workspace admin to connect it.';
    case 'not_configured':
      return 'Slack is not configured on this gateway. See "Connect Slack" in the README.';
    default:
      return 'Your Slack account could not be linked. Try again.';
  }
}

/** What to tell the user for the callback's ?slack_error=<code>. */
export function slackInstallErrorMessage(code: string): string {
  switch (code) {
    case 'access_denied':
      return 'The Slack install was cancelled.';
    case 'invalid_state':
    case 'state_expired':
      return 'That Slack install link expired or was opened in another browser. Start again.';
    case 'scope_not_granted':
      return 'Slack did not grant the permissions Gatepoint needs. Start again and approve them.';
    case 'not_configured':
      return 'Slack is not configured on this gateway. See "Connect Slack" in the README.';
    case 'workspace_in_use':
      return 'That Slack workspace is already connected to another Gatepoint workspace. Disconnect it there first.';
    case 'vault_not_configured':
      return 'The gateway has no credential vault key (VAULT_KEK_V1), so it cannot store the Slack token.';
    default:
      return 'Slack could not be connected. Try again.';
  }
}
