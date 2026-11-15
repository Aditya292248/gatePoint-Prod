// Settings > Slack: install the Slack app for this workspace, pick the approval channel, or
// disconnect. Install is a full-page navigation through the gateway; it comes back to
// /settings?slack=installed or ?slack_error=<code>, which this card reads once and clears.
// Once installed, every signed-in member can link their own Slack account (Sign in with Slack,
// also a navigation, back to ?slack=linked or ?slack_link_error=<code>) or unlink it.
import React, { useCallback, useEffect, useState } from 'react';
import { Hash, Link2, Trash2 } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';

import {
  slackApi,
  slackInstallErrorMessage,
  slackInstallUrl,
  slackLinkErrorMessage,
  slackLinkUrl,
  type SlackChannel,
  type SlackStatus,
} from '../../services/slackApi';
import { Badge, Button } from '../../ui';
import { goTo } from '../../utils/browserNavigation';

const CALLBACK_NOTICES: Record<string, string> = {
  installed: 'Slack is connected. Pick the channel approvals go to.',
  linked: 'Your Slack account is linked.',
};

const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

const SlackCard: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [status, setStatus] = useState<SlackStatus | null>(null);
  const [loading, setLoading] = useState(true);
  // The install or link callback's result (?slack=installed|linked, ?slack_error=<code> or
  // ?slack_link_error=<code>), shown once.
  const [error, setError] = useState(() => {
    const failed = searchParams.get('slack_error');
    const linkFailed = searchParams.get('slack_link_error');
    return failed ? slackInstallErrorMessage(failed) : linkFailed ? slackLinkErrorMessage(linkFailed) : '';
  });
  const [notice, setNotice] = useState(() => CALLBACK_NOTICES[searchParams.get('slack') ?? ''] ?? '');
  const [channels, setChannels] = useState<SlackChannel[] | null>(null);
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [unlinking, setUnlinking] = useState(false);

  // Drop the callback's parameters from the URL once read, so a reload does not repeat the banner.
  useEffect(() => {
    const params = ['slack', 'slack_error', 'slack_link_error'];
    if (!params.some((name) => searchParams.has(name))) return;
    const next = new URLSearchParams(searchParams);
    for (const name of params) next.delete(name);
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const load = useCallback(async () => {
    try {
      const next = await slackApi.getStatus();
      setStatus(next);
      setSelected(next.installation?.channel_id ?? '');
      if (next.installed && next.can_manage) {
        const { channels: list } = await slackApi.listChannels();
        setChannels(list);
      } else {
        setChannels(null);
      }
    } catch (err) {
      setError(messageOf(err, 'Unable to load the Slack connection.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveChannel = async () => {
    if (!selected) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const { channel } = await slackApi.setChannel(selected);
      setNotice(`Approvals will go to #${channel.name}.`);
      await load();
    } catch (err) {
      setError(messageOf(err, 'Unable to save the channel.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setError('');
    setNotice('');
    try {
      await slackApi.uninstall();
      setNotice('Slack is disconnected.');
      await load();
    } catch (err) {
      setError(messageOf(err, 'Unable to disconnect Slack.'));
    } finally {
      setDisconnecting(false);
    }
  };

  const handleUnlink = async () => {
    setUnlinking(true);
    setError('');
    setNotice('');
    try {
      await slackApi.unlink();
      setNotice('Your Slack account is unlinked.');
      await load();
    } catch (err) {
      setError(messageOf(err, 'Unable to unlink your Slack account.'));
    } finally {
      setUnlinking(false);
    }
  };

  const installation = status?.installation ?? null;
  const link = status?.link ?? null;
  const selectedChannel = channels?.find((channel) => channel.id === selected);
  const currentChannel = channels?.find((channel) => channel.id === installation?.channel_id);

  return (
    <section
      className="mt-10 rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/85 p-6"
      aria-labelledby="slack-heading"
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#070707] text-gray-200">
            <Hash className="h-6 w-6" />
          </div>
          <div>
            <h2 id="slack-heading" className="text-lg font-semibold">
              Slack
              {status?.mode === 'fake' && (
                <span className="ml-2 rounded-md border border-gp-muted/60 px-2 py-0.5 text-xs font-normal text-gray-400">
                  Demo workspace
                </span>
              )}
            </h2>
            <p className="text-sm text-gray-400">
              Connect a Slack workspace so approval requests can be answered from a channel.
            </p>
          </div>
        </div>
        {status?.configured && status.can_manage && (
          <div className="flex flex-wrap items-center gap-3">
            {!status.installed ? (
              <button
                type="button"
                onClick={() => goTo(slackInstallUrl())}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-black transition hover:bg-emerald-400"
              >
                <Hash className="h-4 w-4" />
                Connect Slack
              </button>
            ) : (
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={disconnecting}
                className={`inline-flex items-center gap-2 rounded-xl border border-red-500/40 px-4 py-2 text-sm font-semibold text-red-200 transition ${
                  disconnecting ? 'cursor-not-allowed opacity-60' : 'hover:border-red-400 hover:text-red-100'
                }`}
              >
                <Trash2 className="h-4 w-4" />
                {disconnecting ? 'Disconnecting…' : 'Disconnect'}
              </button>
            )}
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          {notice}
        </div>
      )}

      <div className="mt-6 rounded-xl border border-gp-muted/60 bg-[#0e0e0e]/85 p-5 text-sm text-gray-300">
        {loading && !status ? (
          <div>Loading Slack connection…</div>
        ) : !status ? (
          <div className="text-sm text-gray-400">Slack status is unavailable.</div>
        ) : !status.configured ? (
          <div className="text-sm text-gray-400">
            Slack is not configured on this gateway. Set SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and SLACK_SIGNING_SECRET
            (see &quot;Connect Slack&quot; in the README).
          </div>
        ) : !installation ? (
          <div className="text-sm text-gray-400">
            {status.can_manage
              ? 'Not connected. Gatepoint asks only to post messages and to list channels; it cannot read messages.'
              : 'Not connected. Ask a workspace admin to connect Slack.'}
          </div>
        ) : (
          <div className="space-y-5">
            <dl className="grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="text-xs uppercase tracking-wide text-gray-500">Workspace</dt>
                <dd className="text-sm text-white">{installation.team_name || installation.team_id}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-gray-500">Approval channel</dt>
                <dd className="text-sm text-white">
                  {currentChannel
                    ? `#${currentChannel.name}`
                    : installation.channel_id
                      ? installation.channel_id
                      : 'Not set'}
                </dd>
              </div>
            </dl>

            {status.can_manage && channels && (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <label className="flex flex-1 flex-col gap-1">
                  <span className="text-xs uppercase tracking-wide text-gray-500">Send approvals to</span>
                  <select
                    value={selected}
                    onChange={(event) => setSelected(event.target.value)}
                    className="rounded-lg border border-gp-muted/60 bg-[#070707] px-3 py-2 text-sm text-white"
                  >
                    <option value="">Choose a channel…</option>
                    {channels.map((channel) => (
                      <option key={channel.id} value={channel.id}>
                        #{channel.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={handleSaveChannel}
                  disabled={!selected || saving || selected === installation.channel_id}
                  className={`inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-black transition ${
                    !selected || saving || selected === installation.channel_id
                      ? 'cursor-not-allowed opacity-60'
                      : 'hover:bg-emerald-400'
                  }`}
                >
                  {saving ? 'Saving…' : 'Save channel'}
                </button>
              </div>
            )}

            {selectedChannel && !selectedChannel.is_member && (
              <p className="text-xs text-amber-200/90">
                The Gatepoint app is not in #{selectedChannel.name} yet. Invite it there (/invite in Slack) so it can
                post.
              </p>
            )}

            {status.can_link && (
              <div className="flex flex-col gap-3 border-t border-gp-muted/60 pt-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="text-xs uppercase tracking-wide text-gray-500">Your Slack account</div>
                  {link ? (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-white">
                      <Badge tone="info" icon={Link2}>
                        Linked as @{link.slack_name || link.slack_user_id}
                      </Badge>
                    </div>
                  ) : (
                    <p className="mt-1 text-sm text-gray-400">
                      Link it so your approvals from Slack count as you. Gatepoint only learns your Slack user id and
                      name.
                    </p>
                  )}
                </div>
                {link ? (
                  <Button variant="secondary" size="sm" onClick={handleUnlink} loading={unlinking}>
                    Unlink
                  </Button>
                ) : (
                  <Button variant="primary" size="sm" onClick={() => goTo(slackLinkUrl())}>
                    <Link2 aria-hidden="true" />
                    Link my Slack account
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};

export default SlackCard;
