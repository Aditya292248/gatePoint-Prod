import React from 'react';
import { Plus, ChevronRight, MapPin, CircleDot } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import SimpleTopNav from '../components/layout/SimpleTopNav';
import { useAgentsContext } from '../context/AgentsContext';

const AgentsOverview: React.FC = () => {
  const { agents, setCurrentAgentId } = useAgentsContext();
  const navigate = useNavigate();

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
            className="flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-black transition hover:bg-emerald-400"
          >
            <Plus className="h-4 w-4" />
            New agent
          </button>
        </div>

        <div className="mt-10 grid gap-6 sm:grid-cols-2">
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
                  <h2 className="text-lg font-semibold text-white">{agent.name}</h2>
                  <p className="mt-1 text-sm text-gray-400">{agent.description}</p>
                </div>
                <ChevronRight className="h-5 w-5 text-gray-600 transition group-hover:translate-x-1 group-hover:text-gray-300" />
              </div>
              <div className="mt-6 flex items-center gap-4 text-xs text-gray-400">
                <span className="flex items-center gap-1">
                  <MapPin className="h-4 w-4" />
                  {agent.region}
                </span>
                <span className="flex items-center gap-1">
                  <CircleDot className={agent.status === 'Active' ? 'h-4 w-4 text-emerald-400' : 'h-4 w-4 text-yellow-400'} />
                  {agent.status}
                </span>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export default AgentsOverview;

