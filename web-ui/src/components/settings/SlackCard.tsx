// Settings > Slack: install the Slack app for this workspace, pick a channel, or disconnect. Approval
// cards in Slack are not shipped yet, so nothing is posted and the card says so, pointing to the
// Approvals inbox. Install is a full-page navigation through the gateway; it comes back to
// /settings?slack=installed or ?slack_error=<code> (redirected to this page), read once and cleared.
import React, { useCallback, useEffect, useState } from 'react';
import { Hash, Trash2 } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';

import {
  slackApi,
  slackInstallErrorMessage,
  slackInstallUrl,
  type SlackChannel,
  type SlackStatus,
} from '../../services/slackApi';
import { goTo } from '../../utils/browserNavigation';

const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

const SlackCard: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [status, setStatus] = useState<SlackStatus | null>(null);
  const [loading, setLoading] = useState(true);
  // The install callback's result (?slack=installed or ?slack_error=<code>), shown once.
  const [error, setError] = useState(() => {
    const failed = searchParams.get('slack_error');
    return failed ? slackInstallErrorMessage(failed) : '';
  });
  const [notice, setNotice] = useState(() =>
    searchParams.get('slack') === 'installed'
      ? 'Slack is connected. Nothing is posted there yet: requests still wait in your Approvals inbox.'
      : '',
  );
  const [channels, setChannels] = useState<SlackChannel[] | null>(null);
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  // Drop the callback's parameters from the URL once read, so a reload does not repeat the banner.
  useEffect(() => {
    if (!searchParams.has('slack') && !searchParams.has('slack_error')) return;
    const next = new URLSearchParams(searchParams);
    next.delete('slack');
    next.delete('slack_error');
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
      setNotice(`Saved #${channel.name}. It is not used until approval cards in Slack are available.`);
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

  const installation = status?.installation ?? null;
  const selectedChannel = channels?.find((channel) => channel.id === selected);
  const currentChannel = channels?.find((channel) => channel.id === installation?.channel_id);

  return (
    <section className="mt-10 rounded-xl border border-white/[0.06] bg-gp-card p-5" aria-labelledby="slack-heading">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.04] text-gray-300">
            <Hash className="h-5 w-5" />
          </div>
          <div>
            <h2 id="slack-heading" className="text-[15px]/6 font-semibold">
              Slack
              {status?.mode === 'fake' && (
                <span className="ml-2 rounded-md border border-gp-muted/60 px-2 py-0.5 text-xs font-normal text-gray-400">
                  Demo workspace
                </span>
              )}
            </h2>
            <p className="text-[13px]/5 text-gray-400">
              Approval cards in Slack aren&apos;t available yet. Requests that ask you first wait in your{' '}
              <Link to="/approvals" className="text-gp-primary hover:text-gp-highlight">
                Approvals inbox
              </Link>
              .
            </p>
          </div>
        </div>
        {status?.configured && status.can_manage && (
          <div className="flex flex-wrap items-center gap-3">
            {!status.installed ? (
              <button
                type="button"
                onClick={() => goTo(slackInstallUrl())}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3.5 text-sm font-medium text-gray-200 transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                <Hash className="h-4 w-4" />
                Connect Slack
              </button>
            ) : (
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={disconnecting}
                className={`inline-flex h-9 items-center gap-2 rounded-lg border border-gp-block-tint/35 bg-gp-block-tint/10 px-3.5 text-sm font-medium text-gp-block transition-colors ${
                  disconnecting ? 'cursor-not-allowed opacity-60' : 'hover:bg-gp-block-tint/20'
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
          className="mt-4 rounded-lg border border-gp-block-tint/30 bg-gp-block-tint/10 px-3.5 py-2.5 text-sm text-gp-block"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="mt-4 rounded-lg border border-gp-allow-tint/30 bg-gp-allow-tint/10 px-3.5 py-2.5 text-sm text-gp-allow">
          {notice}
        </div>
      )}

      <div className="mt-4 rounded-lg border border-white/[0.06] bg-gp-well p-4 text-sm text-gray-300">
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
              ? 'Not connected. You can connect a workspace now; Gatepoint asks only to post messages and to list channels, and posts nothing until approval cards are available.'
              : 'Not connected. Ask a workspace admin to connect Slack.'}
          </div>
        ) : (
          <div className="space-y-5">
            <dl className="grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium text-gray-500">Workspace</dt>
                <dd className="text-sm text-white">{installation.team_name || installation.team_id}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-gray-500">Channel (not used yet)</dt>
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
                  <span className="text-xs font-medium text-gray-500">Channel for approval cards, later</span>
                  <select
                    value={selected}
                    onChange={(event) => setSelected(event.target.value)}
                    className="h-9 rounded-lg border border-white/10 bg-gp-well px-3 text-sm text-white"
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
                  className={`inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-gp-primary px-3.5 text-sm font-medium text-white transition-colors ${
                    !selected || saving || selected === installation.channel_id
                      ? 'cursor-not-allowed opacity-60'
                      : 'hover:bg-[#5a9dff]'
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
          </div>
        )}
      </div>
    </section>
  );
};

export default SlackCard;
