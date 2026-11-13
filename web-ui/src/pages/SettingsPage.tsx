import React, { useCallback, useMemo, useState, useEffect } from 'react';
import { Key, Copy, Check, Sparkles, Trash2, Shield } from 'lucide-react';
import SimpleTopNav from '../components/layout/SimpleTopNav';
import SlackCard from '../components/settings/SlackCard';
import { useAuth } from '../context/AuthContext';
import {
  dashboardApi,
  type PersonalAccessTokenMetadata,
  type IssuePersonalAccessTokenResponse,
  type TenantMetadataResponse,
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

type TenantKeyState = {
  id: string;
  name: string;
  hasApiKey: boolean;
  apiKeyActive: boolean;
  apiKeyName: string | null;
  apiKeyCreatedAt: string | null;
  apiKeyExpiresAt: string | null;
  apiKeyLastUsedAt: string | null;
  apiKeyRevokedAt: string | null;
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
  const [tenantInfo, setTenantInfo] = useState<TenantKeyState | null>(null);
  const [tenantLoading, setTenantLoading] = useState(true);
  const [tenantError, setTenantError] = useState('');
  const [issuingTenantKey, setIssuingTenantKey] = useState(false);
  const [revokingTenantKey, setRevokingTenantKey] = useState(false);
  const [issuedTenantKey, setIssuedTenantKey] = useState('');
  const [copiedTenantKey, setCopiedTenantKey] = useState(false);

  const loadTenantMetadata = useCallback(async () => {
    setTenantLoading(true);
    setTenantError('');
    try {
      const response: TenantMetadataResponse = await dashboardApi.getTenantMetadata();
      const { tenant } = response;
      setTenantInfo({
        id: tenant.id,
        name: tenant.name,
        hasApiKey: tenant.has_api_key,
        apiKeyActive: tenant.api_key_active,
        apiKeyName: tenant.api_key_name,
        apiKeyCreatedAt: tenant.api_key_created_at,
        apiKeyExpiresAt: tenant.api_key_expires_at,
        apiKeyLastUsedAt: tenant.api_key_last_used_at,
        apiKeyRevokedAt: tenant.api_key_revoked_at,
      });
    } catch (err) {
      console.error('Failed to load tenant metadata', err);
      setTenantError(err instanceof Error ? err.message : 'Unable to load tenant metadata.');
    } finally {
      setTenantLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTenantMetadata();
  }, [loadTenantMetadata]);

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

  const handleCopyTenantKey = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedTenantKey(true);
      setTimeout(() => setCopiedTenantKey(false), 2000);
    } catch (err) {
      console.error('Failed to copy tenant API key', err);
    }
  };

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

  const handleGenerateTenantKey = async () => {
    setIssuingTenantKey(true);
    setTenantError('');
    setCopiedTenantKey(false);
    try {
      const response = await dashboardApi.generateTenantApiKey();
      setIssuedTenantKey(response.api_key);
      await loadTenantMetadata();
    } catch (err) {
      console.error('Failed to generate tenant API key', err);
      setTenantError(err instanceof Error ? err.message : 'Unable to generate tenant API key.');
    } finally {
      setIssuingTenantKey(false);
    }
  };

  const handleRevokeTenantKey = async () => {
    setRevokingTenantKey(true);
    setTenantError('');
    try {
      await dashboardApi.revokeTenantApiKey();
      setIssuedTenantKey('');
      await loadTenantMetadata();
    } catch (err) {
      console.error('Failed to revoke tenant API key', err);
      setTenantError(err instanceof Error ? err.message : 'Unable to revoke tenant API key.');
    } finally {
      setRevokingTenantKey(false);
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
              Manage tenant API credentials and personal access tokens for automations and integrations.
            </p>
          </div>
        </div>

        <section className="mt-10 rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/85 p-6">
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#070707] text-gray-200">
                <Shield className="h-6 w-6" />
              </div>
              <div>
                <h2 className="text-lg font-semibold">Tenant API key</h2>
                <p className="text-sm text-gray-400">
                  Issue a tenant-wide API key for SDKs and command line tools. Keys apply to every agent in your
                  workspace.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleGenerateTenantKey}
                disabled={issuingTenantKey}
                className={`inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-black transition ${
                  issuingTenantKey ? 'cursor-not-allowed opacity-60' : 'hover:bg-emerald-400'
                }`}
              >
                <Sparkles className="h-4 w-4" />
                {issuingTenantKey
                  ? 'Generating…'
                  : tenantInfo?.apiKeyActive
                    ? 'Regenerate tenant key'
                    : 'Generate tenant key'}
              </button>
              {tenantInfo?.hasApiKey && (
                <button
                  type="button"
                  onClick={handleRevokeTenantKey}
                  disabled={revokingTenantKey || issuingTenantKey}
                  className={`inline-flex items-center gap-2 rounded-xl border border-red-500/40 px-4 py-2 text-sm font-semibold text-red-200 transition ${
                    revokingTenantKey || issuingTenantKey
                      ? 'cursor-not-allowed opacity-60'
                      : 'hover:border-red-400 hover:text-red-100'
                  }`}
                >
                  <Trash2 className="h-4 w-4" />
                  {revokingTenantKey ? 'Revoking…' : 'Revoke tenant key'}
                </button>
              )}
            </div>
          </div>

          {tenantError && (
            <div className="mt-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              {tenantError}
            </div>
          )}

          {issuedTenantKey && (
            <div className="mt-6 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5">
              <p className="text-sm font-semibold text-emerald-200">New tenant API key</p>
              <p className="mt-2 break-all font-mono text-sm text-white">{issuedTenantKey}</p>
              <button
                type="button"
                onClick={() => handleCopyTenantKey(issuedTenantKey)}
                className="mt-3 inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 px-3 py-2 text-xs font-semibold text-emerald-200 transition hover:border-emerald-400 hover:text-emerald-100"
              >
                {copiedTenantKey ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copiedTenantKey ? 'Copied' : 'Copy key'}
              </button>
              <p className="mt-3 text-xs text-emerald-200/80">
                Store this key securely—it will not be shown again once you navigate away.
              </p>
            </div>
          )}

          <div className="mt-6 rounded-xl border border-gp-muted/60 bg-[#0e0e0e]/85 p-5 text-sm text-gray-300">
            {tenantLoading ? (
              <div>Loading tenant credentials…</div>
            ) : tenantInfo ? (
              <dl className="grid gap-4 sm:grid-cols-2">
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Tenant</dt>
                  <dd className="text-sm text-white">{tenantInfo.name || 'Unnamed tenant'}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Status</dt>
                  <dd className="text-sm font-semibold text-white">
                    {tenantInfo.apiKeyActive ? 'Active' : tenantInfo.hasApiKey ? 'Inactive' : 'Not issued'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Created</dt>
                  <dd className="text-sm text-white">{formatDate(tenantInfo.apiKeyCreatedAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Expires</dt>
                  <dd className="text-sm text-white">{formatDate(tenantInfo.apiKeyExpiresAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Last used</dt>
                  <dd className="text-sm text-white">{formatDate(tenantInfo.apiKeyLastUsedAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Key name</dt>
                  <dd className="text-sm text-white">{tenantInfo.apiKeyName || 'Not set'}</dd>
                </div>
              </dl>
            ) : (
              <div className="text-sm text-gray-400">No tenant metadata available.</div>
            )}
          </div>
        </section>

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
