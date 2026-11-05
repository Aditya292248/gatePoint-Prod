import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Activity, ShieldCheck, Sparkles, Compass } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import DashboardLayout from '../components/layout/DashboardLayout';
import { useAgentsContext } from '../context/AgentsContext';
import { dashboardApi, type DashboardSummaryResponse } from '../services/dashboardApi';

type AgentIntent = {
  id: string;
  intent?: string;
  toolId?: string;
  timestamp?: string;
  createdAt?: string;
  updatedAt?: string;
  status?: string;
  read?: boolean;
  errorMessage?: string;
  [key: string]: unknown;
};

const getIntentTimestamp = (intent: AgentIntent) => {
  return intent.timestamp || intent.updatedAt || intent.createdAt || '';
};

const formatTimestamp = (value: string) => {
  if (!value) {
    return 'Unknown time';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown time';
  }

  return date.toLocaleString();
};

const statusStyles = (status?: string) => {
  const normalized = (status || '').toLowerCase();
  switch (normalized) {
    case 'succeeded':
      return 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/30';
    case 'failed':
      return 'bg-rose-500/10 text-rose-300 border border-rose-500/30';
    case 'pending':
      return 'bg-amber-500/10 text-amber-300 border border-amber-500/30';
    default:
      return 'bg-[#0e0e0e] text-gray-300 border border-gp-muted/60';
  }
};

const AgentHome: React.FC = () => {
  const { agentId = '' } = useParams<{ agentId: string }>();
  const { agents, refreshAgents, isLoading } = useAgentsContext();
  const navigate = useNavigate();
  const [summary, setSummary] = useState<DashboardSummaryResponse | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState('');
  const [intents, setIntents] = useState<AgentIntent[]>([]);
  const [intentsLoading, setIntentsLoading] = useState(false);
  const [intentsError, setIntentsError] = useState('');

  const agent = useMemo(() => agents.find((item) => item.id === agentId), [agents, agentId]);

  useEffect(() => {
    if (!agentId) {
      return;
    }

    let isActive = true;
    setSummaryLoading(true);
    setSummaryError('');

    dashboardApi
      .getDashboardSummary()
      .then((response) => {
        if (!isActive) {
          return;
        }
        setSummary(response);
      })
      .catch((error) => {
        if (!isActive) {
          return;
        }
        console.error('Failed to fetch dashboard summary', error);
        setSummaryError(error instanceof Error ? error.message : 'Unable to load activity summary.');
      })
      .finally(() => {
        if (isActive) {
          setSummaryLoading(false);
        }
      });

    return () => {
      isActive = false;
    };
  }, [agentId]);

  useEffect(() => {
    if (!agentId) {
      return;
    }

    let isActive = true;
    setIntentsLoading(true);
    setIntentsError('');

    dashboardApi
      .getAgentToolCalls(agentId)
      .then((response) => {
        if (!isActive) {
          return;
        }

        const flattened: AgentIntent[] = [];
        const toolGroups = response?.toolGroups ?? {};
        Object.entries(toolGroups).forEach(([toolKey, group]) => {
          const calls = Array.isArray((group as any)?.calls) ? (group as any).calls : [];
          calls.forEach((call: any) => {
            flattened.push({
              toolId: call?.toolId ?? toolKey,
              ...call,
            });
          });
        });

        flattened.sort((a, b) => {
          const timeA = new Date(getIntentTimestamp(a)).getTime();
          const timeB = new Date(getIntentTimestamp(b)).getTime();
          return timeB - timeA;
        });

        setIntents(flattened);
      })
      .catch((error) => {
        if (!isActive) {
          return;
        }
        console.error('Failed to fetch agent intents', error);
        setIntentsError(error instanceof Error ? error.message : 'Unable to load intent history.');
      })
      .finally(() => {
        if (isActive) {
          setIntentsLoading(false);
        }
      });

    return () => {
      isActive = false;
    };
  }, [agentId]);

  useEffect(() => {
    if (!agent && !isLoading && agentId) {
      void refreshAgents().catch(() => undefined);
    }
  }, [agent, agentId, isLoading, refreshAgents]);

  const goTo = (path: string) => {
    navigate(`/agents/${agentId}${path}`);
  };

  const activityTimestamp = summary ? new Date().toLocaleTimeString() : '';

  return (
    <DashboardLayout>
      <div className="mx-auto max-w-6xl px-6">
        <div className="flex flex-col gap-4 rounded-3xl border border-gp-neutral-border bg-[#0e0e0e]/95 p-8 shadow-[0_35px_90px_-60px_rgba(0,0,0,0.75)]">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h1 className="text-3xl font-bold text-white">{agent?.name || agent?.id || 'Agent overview'}</h1>
              <p className="mt-2 max-w-2xl text-sm text-gray-400">
                Monitor guardrail status, review recent activity, and quickly jump into guardrail creation or testing
                workflows.
              </p>
            </div>
            <Sparkles className="hidden h-12 w-12 text-gp-primary md:block" />
          </div>
        </div>

        <div className="mt-10 grid gap-6 md:grid-cols-3">
          <div className="rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/90 p-6">
            <ShieldCheck className="h-8 w-8 text-gp-primary" />
            <h2 className="mt-4 text-lg font-semibold text-white">Guardrails</h2>
            <p className="mt-2 text-sm text-gray-400">
              Review current guardrails and deploy updates with approval-based workflows.
            </p>
            <button
              type="button"
              onClick={() => goTo('/guardrails/create')}
              className="mt-4 flex items-center gap-2 text-sm font-semibold text-gp-primary hover:text-gp-highlight"
            >
              Create guardrail <ArrowRight className="h-4 w-4" />
            </button>
          </div>

          <div className="rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/90 p-6">
            <Activity className="h-8 w-8 text-gp-primary" />
            <h2 className="mt-4 text-lg font-semibold text-white">Monitor</h2>
            <p className="mt-2 text-sm text-gray-400">Track approvals, denials, and request health for your agent.</p>
            <button
              type="button"
              onClick={() => goTo('/monitor')}
              className="mt-4 flex items-center gap-2 text-sm font-semibold text-gp-primary hover:text-gp-highlight"
            >
              View dashboard <ArrowRight className="h-4 w-4" />
            </button>
          </div>

          <div className="rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/90 p-6">
            <Compass className="h-8 w-8 text-gp-primary" />
            <h2 className="mt-4 text-lg font-semibold text-white">Test</h2>
            <p className="mt-2 text-sm text-gray-400">
              Generate test scenarios and evaluate guardrail performance before shipping updates.
            </p>
            <button
              type="button"
              onClick={() => goTo('/tests/create')}
              className="mt-4 flex items-center gap-2 text-sm font-semibold text-gp-primary hover:text-gp-highlight"
            >
              Create tests <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        <section className="mt-12 grid gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/90 p-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-white">Activity Summary</h2>
                {activityTimestamp ? <p className="text-xs text-gray-500">{activityTimestamp}</p> : null}
              </div>
            </div>
            <div className="mt-4 text-sm text-gray-300">
              {summaryLoading ? (
                <p className="text-gray-500">Loading activity…</p>
              ) : summary ? (
                <>
                  <p className="text-gray-200">{summary.activitySummary || 'No recent activity yet.'}</p>
                  <p className="mt-4 text-sm text-gray-400">
                    {summary.unreadCount} unread intents across {summary.unreadAgents} agents
                  </p>
                </>
              ) : (
                <p className="text-gray-500">{summaryError || 'Unable to load activity summary.'}</p>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/90 p-6">
            <h2 className="text-lg font-semibold text-white">Pending Approvals</h2>
            <div className="mt-4 text-sm text-gray-300">
              {summaryLoading ? (
                <p className="text-gray-500">Loading approvals…</p>
              ) : summary ? (
                <>
                  <p className="text-gray-200">
                    {summary.approvalSummary || 'No actions require your approval right now.'}
                  </p>
                  <div className="mt-4 grid grid-cols-2 gap-4 text-xs">
                    <div className="rounded-xl border border-gp-muted/60 bg-[#070707] p-4">
                      <p className="text-[11px] uppercase tracking-wide text-gray-500">Pending</p>
                      <p className="mt-1 text-lg font-semibold text-white">{summary.pendingCount}</p>
                    </div>
                    <div className="rounded-xl border border-gp-muted/60 bg-[#070707] p-4">
                      <p className="text-[11px] uppercase tracking-wide text-gray-500">Agents affected</p>
                      <p className="mt-1 text-lg font-semibold text-white">{summary.pendingAgents}</p>
                    </div>
                  </div>
                </>
              ) : (
                <p className="text-gray-500">{summaryError || 'Unable to load approval summary.'}</p>
              )}
            </div>
          </div>
        </section>

        <section className="mt-12">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-white">Intent history</h2>
            <span className="text-xs text-gray-500">{intents.length} events</span>
          </div>
          <div className="mt-4">
            {intentsLoading ? (
              <div className="rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/70 p-6 text-sm text-gray-400">
                Loading intents…
              </div>
            ) : intentsError ? (
              <div className="rounded-2xl border border-red-500/40 bg-red-500/10 p-6 text-sm text-red-200">
                {intentsError}
              </div>
            ) : intents.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-gp-muted/60 bg-[#0e0e0e]/70 p-6 text-sm text-gray-400">
                No agent activity since your last visit.
              </div>
            ) : (
              <div className="space-y-4">
                {intents.map((intent) => {
                  const timestamp = getIntentTimestamp(intent);
                  const statusLabel = intent.status
                    ? intent.status.charAt(0).toUpperCase() + intent.status.slice(1)
                    : 'Unknown';

                  return (
                    <div
                      key={intent.id}
                      className={`rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/90 p-5 ${intent.read ? 'opacity-80' : ''}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-white">
                            {intent.intent || `Call to ${intent.toolId ?? 'tool'}`}
                          </p>
                          <p className="mt-1 text-xs text-gray-400">Tool: {intent.toolId ?? 'Unknown'}</p>
                        </div>
                        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${statusStyles(intent.status)}`}>
                          {statusLabel}
                        </span>
                      </div>
                      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-gray-500">
                        <span>{formatTimestamp(timestamp)}</span>
                        <span>{intent.read ? 'Read' : 'Unread'}</span>
                      </div>
                      {intent.errorMessage ? (
                        <p className="mt-3 text-xs text-rose-300">Error: {intent.errorMessage}</p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>
    </DashboardLayout>
  );
};

export default AgentHome;
