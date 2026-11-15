import React, { useCallback, useMemo, useState, useEffect } from 'react';
import { Key, Copy, Check, Sparkles, Trash2 } from 'lucide-react';
import SimpleTopNav from '../components/layout/SimpleTopNav';
import SlackCard from '../components/settings/SlackCard';
import { useAuth } from '../context/AuthContext';
import {
  dashboardApi,
  type PersonalAccessTokenMetadata,
  type IssuePersonalAccessTokenResponse,
} from '../services/dashboardApi';

const formatDate = (value: string | null | undefined) => {
  if (!value) {
    return 'Not set';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString();
};

const SettingsPage: React.FC = () => {
  const { user } = useAuth();
  const [tokens, setTokens] = useState<PersonalAccessTokenMetadata[]>([]);
  const [issuedToken, setIssuedToken] = useState<IssuePersonalAccessTokenResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState('');
  const [copiedTokenId, setCopiedTokenId] = useState('');

  const initials = useMemo(
    () => user?.displayName?.charAt(0).toUpperCase() || user?.email?.charAt(0).toUpperCase() || 'A',
    [user?.displayName, user?.email],
  );

  const loadTokens = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await dashboardApi.listPersonalAccessTokens();
      setTokens(response.tokens);
    } catch (err) {
      console.error('Failed to load personal access tokens', err);
      setError(err instanceof Error ? err.message : 'Unable to load personal access tokens.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  const handleCopy = async (value: string, tokenId: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedTokenId(tokenId);
      setTimeout(() => setCopiedTokenId(''), 2000);
    } catch (err) {
      console.error('Failed to copy token', err);
    }
  };

  const handleGenerate = async () => {
    setCreating(true);
    setError('');
    try {
      const response = await dashboardApi.createPersonalAccessToken();
      setIssuedToken(response);
      await loadTokens();
      setCopiedTokenId('');
    } catch (err) {
      console.error('Failed to generate personal access token', err);
      setError(err instanceof Error ? err.message : 'Unable to generate a personal access token.');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (tokenId: string) => {
    setRevokingId(tokenId);
    setError('');
    try {
      await dashboardApi.revokePersonalAccessToken(tokenId);
      setTokens((prev) => prev.filter((token) => token.id !== tokenId));
      await loadTokens();
    } catch (err) {
      console.error('Failed to revoke token', err);
      setError(err instanceof Error ? err.message : 'Unable to revoke personal access token.');
    } finally {
      setRevokingId('');
    }
  };

  return (
    <div className="min-h-screen bg-gp-background text-white">
      <SimpleTopNav />
      <div className="mx-auto max-w-4xl px-6 pb-16 pt-10">
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#0e0e0e] text-xl font-bold text-white">
            {initials}
          </div>
          <div>
            <h1 className="text-2xl font-semibold">Account settings</h1>
            <p className="text-sm text-gray-400">
              Manage Slack approvals and personal access tokens for scripts and integrations.
            </p>
          </div>
        </div>

        <SlackCard />

        <section className="mt-10 rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/85 p-6">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#070707] text-gray-200">
                <Key className="h-6 w-6" />
              </div>
              <div>
                <h2 className="text-lg font-semibold">Personal access tokens</h2>
                <p className="text-sm text-gray-400">
                  Generate tokens to authenticate API requests outside of the dashboard.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleGenerate}
              disabled={creating}
              className={`flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-black transition ${
                creating ? 'cursor-not-allowed opacity-60' : 'hover:bg-emerald-400'
              }`}
            >
              <Sparkles className="h-4 w-4" />
              {creating ? 'Generating…' : 'Generate new PAT'}
            </button>
          </div>

          {error && (
            <div className="mt-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              {error}
            </div>
          )}

          {issuedToken && (
            <div className="mt-6 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5">
              <p className="text-sm font-semibold text-emerald-200">New personal access token</p>
              <p className="mt-2 break-all font-mono text-sm text-white">{issuedToken.personal_access_token}</p>
              <button
                type="button"
                onClick={() => handleCopy(issuedToken.personal_access_token, 'issued')}
                className="mt-3 inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 px-3 py-2 text-xs font-semibold text-emerald-200 transition hover:border-emerald-400 hover:text-emerald-100"
              >
                {copiedTokenId === 'issued' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copiedTokenId === 'issued' ? 'Copied' : 'Copy token'}
              </button>
              <p className="mt-3 text-xs text-emerald-200/80">
                Make sure to copy your token now. For security reasons it will not be shown again.
              </p>
            </div>
          )}

          <div className="mt-6 rounded-xl border border-gp-muted/60 bg-[#0e0e0e]/85">
            {loading ? (
              <div className="p-6 text-sm text-gray-400">Loading personal access tokens…</div>
            ) : tokens.length === 0 ? (
              <div className="p-6 text-sm text-gray-400">
                No personal access tokens yet. Generate one to get started.
              </div>
            ) : (
              <ul className="divide-y divide-gray-800">
                {tokens.map((token) => (
                  <li key={token.id} className="flex flex-col gap-3 p-5 md:flex-row md:items-center md:justify-between">
                    <div>
                      <p className="text-sm font-semibold text-white">{token.name || 'Untitled token'}</p>
                      <p className="text-xs text-gray-500">Prefix: {token.prefix}</p>
                      <p className="mt-1 text-xs text-gray-500">
                        Created {formatDate(token.created_at)} · Expires {formatDate(token.expires_at)}
                      </p>
                      <p className="mt-1 text-xs text-gray-500">Last used {formatDate(token.last_used_at)}</p>
                      {token.scopes.length > 0 ? (
                        <p className="mt-1 text-xs text-gray-400">Scopes: {token.scopes.join(', ')}</p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy(token.prefix, token.id)}
                      className="inline-flex items-center gap-2 rounded-lg border border-gp-muted/60 px-3 py-2 text-xs font-semibold text-gray-200 transition hover:border-gp-muted/60 hover:text-white"
                    >
                      {copiedTokenId === token.id ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      {copiedTokenId === token.id ? 'Copied prefix' : 'Copy prefix'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRevoke(token.id)}
                      disabled={revokingId === token.id}
                      className={`inline-flex items-center gap-2 rounded-lg border border-red-500/30 px-3 py-2 text-xs font-semibold text-red-200 transition ${
                        revokingId === token.id
                          ? 'cursor-not-allowed opacity-60'
                          : 'hover:border-red-400 hover:text-red-100'
                      }`}
                    >
                      <Trash2 className="h-4 w-4" />
                      {revokingId === token.id ? 'Revoking…' : 'Revoke'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};

export default SettingsPage;
