import React, { useMemo, useState } from 'react';
import { Copy, KeyRound, ShieldAlert, ShieldCheck, Sparkles } from 'lucide-react';

const isBrowser = typeof window !== 'undefined';

const copyToClipboard = async (value: string) => {
  if (!value) {
    return;
  }

  if (navigator?.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  if (!isBrowser) {
    throw new Error('Clipboard API is not available');
  }

  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'absolute';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
};

const formatDateTime = (value?: string | null) => {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return date.toLocaleString();
};

const formatDate = (value?: string | null) => {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return date.toLocaleDateString();
};

type IntegrationFieldProps = {
  label: string;
  value: string;
  placeholder?: string;
  secret?: boolean;
  onCopy: (value: string, label: string) => void;
};

const IntegrationField: React.FC<IntegrationFieldProps> = ({ label, value, placeholder, secret, onCopy }) => {
  const displayValue = value || placeholder || '';
  const showCopy = Boolean(value);

  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-gray-800 bg-gray-950 px-4 py-3">
      <div className="flex-1 min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</p>
        <p
          className={`mt-1 break-all font-mono text-sm ${
            secret ? 'text-emerald-300' : value ? 'text-gray-100' : 'text-gray-600'
          }`}
        >
          {displayValue || '—'}
        </p>
      </div>
      <button
        type="button"
        className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors ${
          showCopy
            ? 'border-purple-500/40 bg-purple-500/10 text-purple-200 hover:bg-purple-500/20'
            : 'border-gray-800 bg-gray-900 text-gray-500 cursor-not-allowed'
        }`}
        onClick={() => showCopy && onCopy(value, label)}
        disabled={!showCopy}
      >
        <Copy className="h-3.5 w-3.5" />
        Copy
      </button>
    </div>
  );
};

type PersonalAccessTokenSummary = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

type IssuedPersonalAccessToken = {
  personal_access_token: string;
  prefix: string;
  name: string;
  scopes: string[];
  expires_at: string;
};

type AgentIntegrationCardProps = {
  tenantId?: string;
  tenantName?: string;
  agentId?: string;
  agentName?: string;
  agentAlias?: string;
  agentRegistered?: boolean;
  agentRegisteredAt?: string | null;
  hasApiKey: boolean;
  apiKeyCreatedAt?: string | null;
  apiKeyExpiresAt?: string | null;
  issuedApiKey?: string;
  generatingApiKey?: boolean;
  apiKeyError?: string;
  onGenerateApiKey?: () => void;
  onRevokeApiKey?: () => void;
  revokingApiKey?: boolean;
  revokeApiKeyError?: string;
  personalAccessTokens?: PersonalAccessTokenSummary[];
  issuedPersonalAccessToken?: IssuedPersonalAccessToken | null;
  issuingPersonalAccessToken?: boolean;
  personalAccessTokenError?: string;
  onGeneratePersonalAccessToken?: () => void;
  onRevokePersonalAccessToken?: (tokenId: string) => void;
  revokingPersonalAccessTokenId?: string;
  revokePersonalAccessTokenError?: string;
};

const AgentIntegrationCard: React.FC<AgentIntegrationCardProps> = ({
  tenantId = '',
  tenantName = '',
  agentId = '',
  agentName = '',
  agentAlias = '',
  agentRegistered = false,
  agentRegisteredAt,
  hasApiKey,
  apiKeyCreatedAt,
  apiKeyExpiresAt,
  issuedApiKey,
  generatingApiKey,
  apiKeyError,
  onGenerateApiKey,
  onRevokeApiKey,
  revokingApiKey,
  revokeApiKeyError,
  personalAccessTokens = [],
  issuedPersonalAccessToken = null,
  issuingPersonalAccessToken = false,
  personalAccessTokenError,
  onGeneratePersonalAccessToken,
  onRevokePersonalAccessToken,
  revokingPersonalAccessTokenId,
  revokePersonalAccessTokenError,
}) => {
  const [copiedLabel, setCopiedLabel] = useState('');

  const resolvedAgentName = agentName || agentId;
  const formattedCreatedAt = formatDateTime(apiKeyCreatedAt);
  const formattedExpiresAt = formatDate(apiKeyExpiresAt);
  const formattedRegisteredAt = formatDateTime(agentRegisteredAt);

  const envSnippet = useMemo(() => {
    const lines = [
      'cd partner-sdk',
      'export BASE_URL=http://localhost:3000',
      tenantId ? `export TENANT_ID=${tenantId}` : '# export TENANT_ID=<tenant-id-from-dashboard>',
      issuedApiKey
        ? `export TENANT_API_KEY=${issuedApiKey}`
        : hasApiKey
          ? '# export TENANT_API_KEY=<existing-tenant-api-key>'
          : '# export TENANT_API_KEY=<generate-in-dashboard>',
      agentId ? `export AGENT_ID=${agentId}` : '# export AGENT_ID=<agent-id-from-dashboard>',
      '# export AGENT_PRIVATE_KEY_B64URL=<agent-private-key>',
      'npx tsx register-agent.ts',
    ];

    return lines.join('\n');
  }, [agentId, hasApiKey, issuedApiKey, tenantId]);

  const handleCopy = async (value: string, label: string) => {
    try {
      await copyToClipboard(value);
      setCopiedLabel(`${label} copied to clipboard`);
      window.setTimeout(() => {
        setCopiedLabel('');
      }, 2000);
    } catch (error) {
      console.error('Failed to copy to clipboard', error);
    }
  };

  const showSnippet = Boolean(tenantId || agentId);

  const registrationBadge = agentRegistered
    ? {
        label: 'Agent registered',
        className: 'bg-emerald-500/10 text-emerald-300',
        Icon: ShieldCheck,
      }
    : {
        label: 'Awaiting registration',
        className: 'bg-yellow-500/10 text-yellow-300',
        Icon: ShieldAlert,
      };
  const RegistrationIcon = registrationBadge.Icon;

  return (
    <div className="mb-8 rounded-xl border border-gray-800 bg-gray-900 p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-sm font-semibold uppercase tracking-wider text-amber-300">Connect partner SDK</h3>
          <p className="mt-2 text-sm text-gray-300">
            Use these values to configure the SDK agent for
            {resolvedAgentName ? ` ` : ' your tenant.'}
            {resolvedAgentName ? (
              <span className="font-semibold text-white">{` ${resolvedAgentName}`}</span>
            ) : (
              ' your tenant.'
            )}
          </p>
          {agentAlias && (
            <p className="mt-1 text-xs text-gray-400">
              Alias: <span className="font-mono text-gray-200">{agentAlias}</span>
            </p>
          )}
          {formattedRegisteredAt && agentRegistered && (
            <p className="mt-1 text-xs text-gray-500">Registered {formattedRegisteredAt}</p>
          )}
        </div>
        <div className="flex flex-col items-end gap-2">
          <span
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${registrationBadge.className}`}
          >
            <RegistrationIcon className="h-4 w-4" />
            {registrationBadge.label}
          </span>
          <span
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${
              hasApiKey ? 'bg-emerald-500/10 text-emerald-300' : 'bg-yellow-500/10 text-yellow-300'
            }`}
          >
            {hasApiKey ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
            {hasApiKey ? 'API key ready' : 'API key needed'}
          </span>
        </div>
      </div>

      <div className="mt-6 space-y-4">
        <IntegrationField
          label="Tenant ID"
          value={tenantId}
          placeholder="Sign in to load tenant context"
          onCopy={handleCopy}
        />
        <IntegrationField
          label="Agent ID"
          value={agentId}
          placeholder="Select an agent to populate"
          onCopy={handleCopy}
        />
        <IntegrationField
          label="Agent alias"
          value={agentAlias || ''}
          placeholder="Alias appears once the agent is registered"
          onCopy={handleCopy}
        />

        {issuedApiKey ? (
          <IntegrationField
            label="New tenant API key"
            value={issuedApiKey}
            secret
            onCopy={handleCopy}
          />
        ) : (
          <div className="rounded-lg border border-dashed border-purple-500/40 bg-purple-500/5 p-4">
            <div className="flex items-start gap-3">
              <div className="rounded-lg bg-purple-500/20 p-2">
                <KeyRound className="h-4 w-4 text-purple-200" />
              </div>
              <div className="flex-1 text-sm text-gray-300">
                <p className="font-semibold text-purple-200">Generate tenant API key</p>
                <p className="mt-1 text-xs text-gray-400">
                  Create a tenant API key to let the SDK authenticate when registering and issuing certificates.
                  If a key already exists, generating a new one will rotate it.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={onGenerateApiKey}
                    disabled={!onGenerateApiKey || generatingApiKey}
                    className={`flex items-center gap-2 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                      generatingApiKey
                        ? 'bg-gray-800 text-gray-400 cursor-wait'
                        : 'bg-purple-600 text-white hover:bg-purple-500'
                    }`}
                  >
                    <Sparkles className="h-4 w-4" />
                    {generatingApiKey ? 'Issuing key…' : hasApiKey ? 'Rotate API key' : 'Generate API key'}
                  </button>
                  {hasApiKey && onRevokeApiKey ? (
                    <button
                      type="button"
                      onClick={onRevokeApiKey}
                      disabled={revokingApiKey}
                      className={`flex items-center gap-2 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                        revokingApiKey
                          ? 'bg-gray-800 text-gray-400 cursor-wait'
                          : 'border border-red-500/60 text-red-200 hover:bg-red-500/10'
                      }`}
                    >
                      {revokingApiKey ? 'Revoking…' : 'Revoke API key'}
                    </button>
                  ) : null}
                  {formattedCreatedAt && (
                    <span className="text-xs text-gray-400">
                      Last issued {formattedCreatedAt}
                      {formattedExpiresAt ? ` · Expires ${formattedExpiresAt}` : ''}
                    </span>
                  )}
                </div>
                {apiKeyError && (
                  <p className="mt-2 text-xs text-red-300">{apiKeyError}</p>
                )}
                {revokeApiKeyError && (
                  <p className="mt-2 text-xs text-red-300">{revokeApiKeyError}</p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {issuedApiKey && (
        <p className="mt-3 text-xs font-medium text-amber-300">
          Copy this key now. For security reasons it won’t be shown again after you navigate away.
        </p>
      )}

      <div className="mt-6 rounded-lg border border-dashed border-blue-500/40 bg-blue-500/5 p-4">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-blue-500/20 p-2">
            <Sparkles className="h-4 w-4 text-blue-200" />
          </div>
          <div className="flex-1 text-sm text-gray-300">
            <p className="font-semibold text-blue-200">Create a personal access token</p>
            <p className="mt-1 text-xs text-gray-400">
              Short-lived tokens let you authenticate the CLI without sharing your tenant API key. Each token is shown
              only once and automatically expires.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onGeneratePersonalAccessToken}
                disabled={!onGeneratePersonalAccessToken || issuingPersonalAccessToken}
                className={`flex items-center gap-2 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                  issuingPersonalAccessToken
                    ? 'bg-gray-800 text-gray-400 cursor-wait'
                    : 'bg-blue-600 text-white hover:bg-blue-500'
                }`}
              >
                <Sparkles className="h-4 w-4" />
                {issuingPersonalAccessToken ? 'Issuing token…' : 'Create personal access token'}
              </button>
              {personalAccessTokens.length > 0 && (
                <span className="text-xs text-gray-400">
                  {personalAccessTokens.length} active {personalAccessTokens.length === 1 ? 'token' : 'tokens'}
                </span>
              )}
            </div>
            {personalAccessTokenError && (
              <p className="mt-2 text-xs text-red-300">{personalAccessTokenError}</p>
            )}
            {issuedPersonalAccessToken && (
              <div className="mt-3">
                <IntegrationField
                  label="New personal access token"
                  value={issuedPersonalAccessToken.personal_access_token}
                  secret
                  onCopy={handleCopy}
                />
                <p className="mt-2 text-xs text-amber-300">
                  Copy this token now. You won’t be able to retrieve it later.
                </p>
              </div>
            )}
            {personalAccessTokens.length > 0 && (
              <div className="mt-4">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400">Recent tokens</h4>
                <ul className="mt-2 space-y-2 text-xs text-gray-400">
                  {personalAccessTokens.slice(0, 3).map((token) => (
                    <li key={token.id} className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-gray-200">{token.name}</span>
                      <span className="rounded bg-gray-800 px-2 py-0.5 font-mono text-[11px] text-gray-300">
                        {token.prefix}••••
                      </span>
                      <span className="text-gray-500">
                        {token.revoked_at
                          ? `Revoked ${formatDateTime(token.revoked_at)}`
                          : `Expires ${formatDateTime(token.expires_at)}`}
                      </span>
                      {!token.revoked_at ? (
                        <button
                          type="button"
                          onClick={() => onRevokePersonalAccessToken?.(token.id)}
                          disabled={!onRevokePersonalAccessToken || revokingPersonalAccessTokenId === token.id}
                          className={`rounded border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                            revokingPersonalAccessTokenId === token.id
                              ? 'border-gray-700 text-gray-500 cursor-wait'
                              : 'border-red-500/60 text-red-200 hover:bg-red-500/10'
                          }`}
                        >
                          {revokingPersonalAccessTokenId === token.id ? 'Revoking…' : 'Revoke'}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {revokePersonalAccessTokenError && (
                  <p className="mt-2 text-xs text-red-300">{revokePersonalAccessTokenError}</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {showSnippet && (
        <div className="mt-6">
          <div className="mb-2 flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400">Shell snippet</h4>
            <button
              type="button"
              onClick={() => handleCopy(envSnippet, 'Shell snippet')}
              className="flex items-center gap-1 rounded-md border border-gray-700 px-2 py-1 text-xs text-gray-300 hover:border-purple-500/60 hover:text-white"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy snippet
            </button>
          </div>
          <pre className="max-h-48 overflow-auto rounded-lg border border-gray-800 bg-gray-950 p-4 text-xs text-gray-200">
            <code>{envSnippet}</code>
          </pre>
        </div>
      )}

      {copiedLabel && (
        <p className="mt-3 text-xs text-emerald-300">{copiedLabel}</p>
      )}

      {tenantName && (
        <p className="mt-4 text-xs text-gray-500">
          Workspace: <span className="font-mono text-gray-300">{tenantName}</span>
        </p>
      )}
    </div>
  );
};

export default AgentIntegrationCard;
