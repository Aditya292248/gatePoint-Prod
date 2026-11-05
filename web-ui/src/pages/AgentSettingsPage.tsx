import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, Check, Copy, FileText, KeyRound, Loader2, Trash2 } from 'lucide-react';
import DashboardLayout from '../components/layout/DashboardLayout';
import { useAgentsContext } from '../context/AgentsContext';

const formatDateTime = (value: string | null | undefined) => {
  if (!value) {
    return 'Not available';
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return 'Not available';
  }

  return date.toLocaleString();
};

const AgentSettingsPage: React.FC = () => {
  const { agentId = '' } = useParams<{ agentId: string }>();
  const navigate = useNavigate();
  const { agents, isLoading, refreshAgents, deleteAgent } = useAgentsContext();
  const [copiedField, setCopiedField] = useState('');
  const [error, setError] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const agent = useMemo(() => agents.find((item) => item.id === agentId), [agents, agentId]);

  useEffect(() => {
    if (!agentId) {
      return;
    }

    if (!agent && !isLoading) {
      void refreshAgents().catch(() => undefined);
    }
  }, [agentId, agent, isLoading, refreshAgents]);

  const handleCopy = async (value: string, field: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(''), 2000);
    } catch (err) {
      console.error('Failed to copy to clipboard', err);
    }
  };

  const handleDelete = async () => {
    if (!agentId || isDeleting) {
      return;
    }

    setIsDeleting(true);
    setError('');

    try {
      await deleteAgent(agentId);
      navigate('/dashboard');
    } catch (err) {
      console.error('Failed to delete agent', err);
      setError(err instanceof Error ? err.message : 'Unable to delete agent.');
      setShowDeleteConfirm(true);
    } finally {
      setIsDeleting(false);
    }
  };

  if (!agentId) {
    return (
      <DashboardLayout>
        <div className="mx-auto max-w-4xl px-4 py-12 text-center text-sm text-gray-400">
          Select an agent to manage its settings.
        </div>
      </DashboardLayout>
    );
  }

  if (isLoading && !agent) {
    return (
      <DashboardLayout>
        <div className="flex min-h-[60vh] items-center justify-center">
          <div className="flex items-center gap-3 rounded-xl border border-gp-muted/60 bg-[#0e0e0e]/85 px-4 py-3 text-sm text-gray-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading agent details…
          </div>
        </div>
      </DashboardLayout>
    );
  }

  if (!agent) {
    return (
      <DashboardLayout>
        <div className="mx-auto max-w-3xl px-6 py-16">
          <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-8 text-left text-amber-100">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-1 h-5 w-5" />
              <div>
                <h2 className="text-lg font-semibold">Agent not found</h2>
                <p className="mt-2 text-sm text-amber-100/80">
                  We couldn’t load this agent. It may have been removed or you might not have access to it.
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/dashboard')}
                  className="mt-4 inline-flex items-center justify-center rounded-lg border border-amber-400/40 px-4 py-2 text-sm font-semibold text-amber-100 transition hover:border-amber-300 hover:text-amber-50"
                >
                  Return to agents
                </button>
              </div>
            </div>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="mx-auto max-w-6xl px-6 py-8">
        <header className="rounded-3xl border border-gp-neutral-border bg-[#0e0e0e]/95 p-8 shadow-[0_35px_90px_-60px_rgba(0,0,0,0.75)]">
          <h1 className="text-3xl font-semibold text-white">Agent settings</h1>
          <p className="mt-2 max-w-2xl text-sm text-gray-400">
            Manage credentials, integrations, and lifecycle actions for{' '}
            <span className="font-semibold text-white">{agent.name || agent.id}</span>.
          </p>
        </header>

        {error && (
          <div className="mt-8 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        <section className="mt-10 grid gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/85 p-6">
            <div className="flex items-center gap-3">
              <KeyRound className="h-6 w-6 text-emerald-400" />
              <div>
                <h2 className="text-lg font-semibold text-white">Agent identity</h2>
                <p className="text-sm text-gray-400">Copy identifiers for SDKs and API clients.</p>
              </div>
            </div>

            <dl className="mt-6 space-y-4 text-sm">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <dt className="text-gray-400">Agent ID</dt>
                  <dd className="font-mono text-xs text-white">{agent.id}</dd>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(agent.id, 'agent-id')}
                  className="inline-flex items-center gap-2 rounded-lg border border-gp-muted/60 px-3 py-2 text-xs font-semibold text-gray-200 transition hover:border-gp-muted/60 hover:text-white"
                >
                  {copiedField === 'agent-id' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copiedField === 'agent-id' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="grid gap-2">
                <dt className="text-gray-400">Display name</dt>
                <dd className="text-white">{agent.name || agent.id || 'Unnamed agent'}</dd>
              </div>
              <div className="grid gap-2">
                <dt className="text-gray-400">Status</dt>
                <dd className="text-white capitalize">{agent.status}</dd>
              </div>
              <div className="grid gap-2">
                <dt className="text-gray-400">Created</dt>
                <dd className="text-white">{formatDateTime(agent.createdAt)}</dd>
              </div>
              <div className="grid gap-2">
                <dt className="text-gray-400">Registered</dt>
                <dd className="text-white">
                  {agent.registeredAt ? formatDateTime(agent.registeredAt) : 'Pending registration'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/85 p-6">
            <div className="flex items-center gap-3">
              <FileText className="h-6 w-6 text-gp-primary" />
              <div>
                <h2 className="text-lg font-semibold text-white">Environment template</h2>
                <p className="text-sm text-gray-400">Reference values to connect this agent with the partner SDK.</p>
              </div>
            </div>

            <pre className="mt-6 overflow-x-auto rounded-xl border border-gp-muted/60 bg-gp-background p-4 text-xs text-gray-300">
              {`BASE_URL=<your-gatepoint-api-url>
TENANT_ID=${agent.tenantId}
TENANT_API_KEY=<tenant-api-key>
AGENT_ID=${agent.id}
AGENT_PRIVATE_KEY_PATH=.gatepoint/agent.ed25519`}
            </pre>
            <p className="mt-3 text-xs text-gray-500">
              The SDK reads <code className="font-mono text-[11px] text-gray-300">AGENT_PRIVATE_KEY_PATH</code> to load
              the Ed25519 key from disk. Store the private key securely and never commit it to version control.
            </p>
          </div>
        </section>

        <section className="mt-10 rounded-2xl border border-red-500/30 bg-red-500/5 p-6">
          <div className="flex items-start gap-3">
            <Trash2 className="mt-1 h-6 w-6 text-red-400" />
            <div className="flex-1">
              <h2 className="text-lg font-semibold text-white">Delete agent</h2>
              <p className="mt-1 text-sm text-red-200/80">
                Removing an agent deletes its guardrails, tests, approvals, and activity history. This action cannot be
                undone.
              </p>
              {!showDeleteConfirm ? (
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(true)}
                  disabled={isDeleting}
                  className={`mt-4 inline-flex items-center gap-2 rounded-lg border border-red-500/40 px-4 py-2 text-sm font-semibold text-red-200 transition ${
                    isDeleting ? 'cursor-not-allowed opacity-60' : 'hover:border-red-400 hover:text-red-100'
                  }`}
                >
                  <Trash2 className="h-4 w-4" />
                  Delete this agent
                </button>
              ) : (
                <div className="mt-4 space-y-4 rounded-xl border border-red-500/50 bg-red-500/10 p-4">
                  <p className="text-sm text-red-200">
                    Deleting this agent will remove its guardrails, test scenarios, and historical activity. This action
                    cannot be undone. Confirm to permanently delete{' '}
                    <span className="font-semibold text-red-100">{agent.name || agent.id}</span>.
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={handleDelete}
                      disabled={isDeleting}
                      className={`inline-flex items-center gap-2 rounded-lg bg-red-500 px-4 py-2 text-sm font-semibold text-white transition ${
                        isDeleting ? 'cursor-not-allowed opacity-60' : 'hover:bg-red-400'
                      }`}
                    >
                      {isDeleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      {isDeleting ? 'Deleting…' : 'Confirm deletion'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDeleteConfirm(false)}
                      disabled={isDeleting}
                      className={`inline-flex items-center gap-2 rounded-lg border border-red-500/30 px-4 py-2 text-sm font-semibold text-red-200 transition ${
                        isDeleting ? 'cursor-not-allowed opacity-60' : 'hover:border-red-400 hover:text-red-100'
                      }`}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </DashboardLayout>
  );
};

export default AgentSettingsPage;
