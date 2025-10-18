import React, { useState } from 'react';
import { Copy, ShieldAlert, ShieldCheck } from 'lucide-react';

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


type AgentIntegrationCardProps = {
  tenantId?: string;
  tenantName?: string;
  agentId?: string;
  agentName?: string;
  agentAlias?: string;
  agentRegistered?: boolean;
  agentRegisteredAt?: string | null;
};

const AgentIntegrationCard: React.FC<AgentIntegrationCardProps> = ({
  tenantId = '',
  tenantName = '',
  agentId = '',
  agentName = '',
  agentAlias = '',
  agentRegistered = false,
  agentRegisteredAt,
}) => {
  const [copiedLabel, setCopiedLabel] = useState('');

  const resolvedAgentName = agentName || agentId;
  const formattedRegisteredAt = formatDateTime(agentRegisteredAt);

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
        </div>
      </div>

      <div className="mt-6 space-y-4">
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

      </div>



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
