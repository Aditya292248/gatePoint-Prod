// Settings > Notifications > Slack approval delivery: install the Slack app for this workspace, pick a
// channel, or disconnect. Approval cards in Slack are not built yet, so nothing is posted and the row
// says so plainly, pointing to the Approvals inbox. Install, channel and disconnect are for workspace
// admins (can_manage); everyone else is told who can do them. Install is a full-page navigation
// through the gateway; it comes back to /settings?slack=installed or ?slack_error=<code> (redirected
// to the Settings page), read once and cleared. A row inside the Notifications panel.
import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { Status, Select } from '../../app/ui/kit';
import { textLink } from '../../app/ui/styles';
import {
  slackApi,
  slackInstallErrorMessage,
  slackInstallUrl,
  type SlackChannel,
  type SlackStatus,
} from '../../services/slackApi';
import { Button, Skeleton } from '../../ui';
import { goTo } from '../../utils/browserNavigation';

const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

const Fact: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div>
    <dt className="text-[13px]/normal text-gp-fg-2">{label}</dt>
    <dd className="text-[15px]/normal text-gp-fg-1">{children}</dd>
  </div>
);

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

  // Drop the callback's parameters from the URL once read, so a reload does not repeat the message.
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
  const unchanged = !selected || selected === installation?.channel_id;

  let detail: React.ReactNode;
  if (loading && !status) {
    detail = (
      <div aria-busy="true" aria-label="Loading the Slack connection" className="flex flex-col gap-2">
        <Skeleton className="h-4 w-56" />
      </div>
    );
  } else if (!status) {
    detail = <p className="text-sm/normal text-gp-fg-2">Slack status is unavailable.</p>;
  } else if (!status.configured) {
    detail = (
      <p className="text-sm/normal text-gp-fg-2">
        Slack is not configured on this gateway. Whoever runs it sets SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and
        SLACK_SIGNING_SECRET (see &quot;Connect Slack&quot; in the README).
      </p>
    );
  } else if (!installation) {
    detail = (
      <p className="text-sm/normal text-gp-fg-2">
        {status.can_manage
          ? 'Not connected. You can connect a Slack workspace now; Gatepoint asks only to post messages and to list channels, and posts nothing until approval cards are available.'
          : 'Not connected. Only workspace admins can connect Slack: ask a workspace admin if you need it.'}
      </p>
    );
  } else {
    detail = (
      <div className="flex flex-col gap-4">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Fact label="Slack workspace">{installation.team_name || installation.team_id}</Fact>
          <Fact label="Channel (not used yet)">
            {currentChannel ? `#${currentChannel.name}` : installation.channel_id ? installation.channel_id : 'Not set'}
          </Fact>
        </dl>

        {status.can_manage && channels ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="slack-channel" className="text-[15px]/normal font-semibold text-gp-fg-1">
              Channel for approval cards, later
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                id="slack-channel"
                wrapperClassName="min-w-[220px] flex-1 sm:max-w-xs"
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="">Choose a channel…</option>
                {channels.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    #{channel.name}
                  </option>
                ))}
              </Select>
              <Button
                variant="secondary"
                size="sm"
                loading={saving}
                disabled={unchanged}
                onClick={() => void handleSaveChannel()}
              >
                Save channel
              </Button>
            </div>
            {selectedChannel && !selectedChannel.is_member ? (
              <p className="text-[13px]/normal text-gp-fg-2">
                The Gatepoint app is not in #{selectedChannel.name} yet. Invite it there (/invite in Slack) so it can
                post.
              </p>
            ) : null}
          </div>
        ) : null}
        {!status.can_manage ? (
          <p className="text-sm/normal text-gp-fg-2">
            Only workspace admins can change the channel or disconnect Slack.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <section
      className="flex flex-col gap-4 border-t border-gp-line px-5 py-4 first:border-t-0 max-md:px-4"
      aria-labelledby="slack-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <h3 id="slack-heading" className="text-base/snug font-semibold text-gp-fg-1">
            Slack approval delivery
            {status?.mode === 'fake' ? (
              <span className="ml-2 text-sm font-normal text-gp-fg-2">(demo Slack workspace)</span>
            ) : null}
          </h3>
          <p className="mt-1 text-sm/normal text-gp-fg-2">
            Approval cards in Slack aren&apos;t available yet: they are still being built, so Gatepoint posts nothing to
            Slack. Requests that need a decision wait in your{' '}
            <Link to="/approvals" className={textLink}>
              Approvals inbox
            </Link>
            .
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Status tone="neutral">Not available yet</Status>
          {status?.configured && status.can_manage ? (
            !status.installed ? (
              <Button variant="secondary" size="sm" onClick={() => goTo(slackInstallUrl())}>
                Connect Slack
              </Button>
            ) : (
              <Button variant="danger" size="sm" loading={disconnecting} onClick={() => void handleDisconnect()}>
                Disconnect
              </Button>
            )
          ) : null}
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-sm/normal text-gp-block">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm/normal text-gp-allow">
          {notice}
        </p>
      ) : null}

      {detail}
    </section>
  );
};

export default SlackCard;
