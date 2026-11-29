// Personal access tokens (GET/POST /v1/dashboard/personal-access-tokens, POST .../:id/revoke): for
// scripts that call the dashboard API. A new token is shown once, right after it is created.
import React, { useState } from 'react';
import { KeyRound } from 'lucide-react';
import {
  dashboardApi,
  type IssuePersonalAccessTokenResponse,
  type PersonalAccessTokenMetadata,
} from '../../../services/dashboardApi';
import { EmptyState, Skeleton } from '../../../ui';
import { useReloadableResource } from '../../data/useReloadableResource';
import CopyField from '../../ui/CopyField';
import { button, card, cardHead, cardPad, cardTitle, cx } from '../../ui/styles';

const when = (value: string | null | undefined) => {
  if (!value) return 'never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

// Module-level so the hook loads once, not on every render. Revoked tokens are not worth listing.
const loadTokens = async () =>
  (await dashboardApi.listPersonalAccessTokens()).tokens.filter((token) => !token.revoked_at);

const AccessTokensCard: React.FC = () => {
  const [list, load] = useReloadableResource(loadTokens);
  const [issued, setIssued] = useState<IssuePersonalAccessTokenResponse | null>(null);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const create = async () => {
    setCreating(true);
    setActionError(null);
    try {
      setIssued(await dashboardApi.createPersonalAccessToken());
      await load();
    } catch (error) {
      setActionError(messageOf(error, 'Could not create a token.'));
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (token: PersonalAccessTokenMetadata) => {
    setRevokingId(token.id);
    setActionError(null);
    try {
      await dashboardApi.revokePersonalAccessToken(token.id);
      if (issued?.prefix === token.prefix) setIssued(null);
      await load();
    } catch (error) {
      setActionError(messageOf(error, 'Could not revoke the token.'));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <section className={card} aria-labelledby="pat-title">
      <div className={cardHead}>
        <h2 id="pat-title" className={cardTitle}>
          Personal access tokens
        </h2>
        <button type="button" className={button('primary', 'sm')} onClick={() => void create()} disabled={creating}>
          {creating ? 'Creating…' : 'Create token'}
        </button>
      </div>
      <div className={cx(cardPad, 'flex flex-col gap-4 pt-2')}>
        <p className="text-sm/normal text-gray-400">
          For scripts that call the Gatepoint dashboard API as you. Agents do not use these: they connect from the
          Connect AI page or with a grant token from Agents.
        </p>

        {actionError ? (
          <p role="alert" className="text-sm/normal text-gp-block">
            {actionError}
          </p>
        ) : null}

        {issued ? (
          <div className="flex flex-col gap-2 rounded-xl border border-gp-allow-tint/30 bg-gp-allow-tint/10 p-4">
            <b className="text-sm/normal">New token</b>
            <CopyField value={issued.personal_access_token} label="Copy the new token" />
            <p className="text-xs/normal text-gray-400">Copy it now. Gatepoint does not show it again.</p>
          </div>
        ) : null}

        {list.status === 'loading' ? (
          <div aria-busy="true" aria-label="Loading your tokens" className="flex flex-col gap-2">
            <Skeleton className="h-12 w-full" />
          </div>
        ) : null}
        {list.status === 'error' ? (
          <p role="alert" className="text-sm/normal text-gp-block">
            Could not load your tokens: {list.error.message}
          </p>
        ) : null}
        {list.status === 'ready' && list.data.length === 0 ? (
          <EmptyState icon={KeyRound} title="No tokens" description="Create one when a script needs API access." />
        ) : null}
        {list.status === 'ready' && list.data.length > 0 ? (
          <ul className="flex flex-col divide-y divide-gp-muted/60 rounded-xl border border-gp-muted/60 bg-[#070707]">
            {list.data.map((token) => (
              <li key={token.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1 text-sm/normal">
                  <b className="font-semibold">{token.name || 'Untitled token'}</b>{' '}
                  <span className="font-mono text-xs text-gray-500">{token.prefix}…</span>
                  <span className="mt-0.5 block text-xs/normal text-gray-500">
                    Created {when(token.created_at)} · expires {when(token.expires_at)} · last used{' '}
                    {when(token.last_used_at)}
                  </span>
                </span>
                <button
                  type="button"
                  className={button('default', 'sm')}
                  onClick={() => void revoke(token)}
                  disabled={revokingId === token.id}
                  aria-label={`Revoke ${token.name || token.prefix}`}
                >
                  {revokingId === token.id ? 'Revoking…' : 'Revoke'}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
};

export default AccessTokensCard;
