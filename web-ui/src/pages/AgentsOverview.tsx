import React, { useEffect, useState } from 'react';
import { Plus, ChevronRight, Activity, CircleDot } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import SimpleTopNav from '../components/layout/SimpleTopNav';
import { useAgentsContext } from '../context/AgentsContext';

const formatDateTime = (value: string | null | undefined) => {
  if (!value) {
    return 'Unknown';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown';
  }

  return date.toLocaleString();
};

const AgentsOverview: React.FC = () => {
  const { agents, setCurrentAgentId, createAgent, isLoading, error, refreshAgents } = useAgentsContext();
  const navigate = useNavigate();
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [creationError, setCreationError] = useState('');

  useEffect(() => {
    void refreshAgents().catch(() => {
      // errors handled via context state
    });
  }, [refreshAgents]);

  const handleCreateAgent = async () => {
    if (creatingAgent) {
      return;
    }

    const input = typeof window !== 'undefined'
      ? window.prompt('Give your agent a friendly name (optional)')
      : '';

    if (input === null) {
      return;
    }

    const trimmedName = input?.trim();

    setCreatingAgent(true);
    setCreationError('');

    try {
      const agent = await createAgent(trimmedName ? { name: trimmedName } : {});
      setCurrentAgentId(agent.id);
      navigate(`/agents/${agent.id}`);
    } catch (err) {
      setCreationError(err instanceof Error ? err.message : 'Failed to create agent.');
    } finally {
      setCreatingAgent(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      <SimpleTopNav />
      <div className="mx-auto max-w-6xl px-6 pb-12 pt-10">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h1 className="text-3xl font-bold">Your agents</h1>
            <p className="mt-2 text-sm text-gray-400">
              Manage your agents, review their guardrails, and launch new experiences.
            </p>
          </div>
          <button
            type="button"
            onClick={handleCreateAgent}
            disabled={creatingAgent}
            className={`flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-black transition ${
              creatingAgent ? 'cursor-not-allowed opacity-60' : 'hover:bg-emerald-400'
            }`}
          >
            <Plus className="h-4 w-4" />
            {creatingAgent ? 'Creating…' : 'New agent'}
          </button>
        </div>

        {(error || creationError) && (
          <div className="mt-6 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {creationError || error}
          </div>
        )}

        <div className="mt-10">
          {isLoading ? (
            <div className="flex items-center justify-center rounded-2xl border border-gray-800 bg-gray-900/40 py-20 text-gray-400">
              Loading agents…
            </div>
          ) : agents.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-gray-800 bg-gray-900/40 p-10 text-center text-sm text-gray-400">
              No agents yet. Create your first agent to connect guardrails, monitor activity, and issue policies.
            </div>
          ) : (
            <div className="grid gap-6 sm:grid-cols-2">
              {agents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => {
                    setCurrentAgentId(agent.id);
                    navigate(`/agents/${agent.id}`);
                  }}
                  className="group rounded-2xl border border-gray-800 bg-gray-900/60 p-6 text-left transition hover:border-gray-700 hover:bg-gray-900"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="text-lg font-semibold text-white">{agent.alias || agent.name}</h2>
                      <p className="mt-1 text-sm text-gray-400">ID: {agent.id}</p>
                      <p className="mt-1 text-xs text-gray-500">Created {formatDateTime(agent.createdAt)}</p>
                    </div>
                    <ChevronRight className="h-5 w-5 text-gray-600 transition group-hover:translate-x-1 group-hover:text-gray-300" />
                  </div>
                  <div className="mt-6 grid grid-cols-2 gap-4 text-xs text-gray-300">
                    <div className="flex items-center gap-2 rounded-xl border border-gray-800 bg-gray-900/60 p-3">
                      <Activity className="h-4 w-4 text-blue-400" />
                      <div>
                        <p className="text-[11px] uppercase tracking-wide text-gray-500">Pending approvals</p>
                        <p className="text-sm font-semibold text-white">{agent.pendingCount}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 rounded-xl border border-gray-800 bg-gray-900/60 p-3">
                      <CircleDot
                        className={`h-4 w-4 ${agent.status.toLowerCase() === 'active' ? 'text-emerald-400' : 'text-amber-400'}`}
                      />
                      <div>
                        <p className="text-[11px] uppercase tracking-wide text-gray-500">Status</p>
                        <p className="text-sm font-semibold text-white">{agent.status}</p>
                      </div>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AgentsOverview;

