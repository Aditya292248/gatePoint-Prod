import React from 'react';
import { ArrowRight, Activity, ShieldCheck, Sparkles, Compass } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import DashboardLayout from '../components/layout/DashboardLayout';
import { useAgentsContext } from '../context/AgentsContext';

const AgentHome: React.FC = () => {
  const { agentId = '' } = useParams<{ agentId: string }>();
  const { agents } = useAgentsContext();
  const agent = agents.find((item) => item.id === agentId);
  const navigate = useNavigate();

  const goTo = (path: string) => {
    navigate(`/agents/${agentId}${path}`);
  };

  return (
    <DashboardLayout>
      <div className="mx-auto max-w-6xl px-6">
        <div className="flex flex-col gap-4 rounded-3xl border border-gray-800 bg-gradient-to-br from-gray-950 via-gray-900 to-gray-950 p-8">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h1 className="text-3xl font-bold text-white">{agent?.name ?? 'Agent overview'}</h1>
              <p className="mt-2 max-w-2xl text-sm text-gray-400">
                Monitor guardrail status, review recent activity, and quickly jump into guardrail creation or testing workflows.
              </p>
            </div>
            <Sparkles className="hidden h-12 w-12 text-emerald-400 md:block" />
          </div>
        </div>

        <div className="mt-10 grid gap-6 md:grid-cols-3">
          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
            <ShieldCheck className="h-8 w-8 text-emerald-400" />
            <h2 className="mt-4 text-lg font-semibold text-white">Guardrails</h2>
            <p className="mt-2 text-sm text-gray-400">
              Review current guardrails and deploy updates with approval-based workflows.
            </p>
            <button
              type="button"
              onClick={() => goTo('/guardrails/create')}
              className="mt-4 flex items-center gap-2 text-sm font-semibold text-emerald-400 hover:text-emerald-300"
            >
              Create guardrail <ArrowRight className="h-4 w-4" />
            </button>
          </div>

          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
            <Activity className="h-8 w-8 text-blue-400" />
            <h2 className="mt-4 text-lg font-semibold text-white">Monitor</h2>
            <p className="mt-2 text-sm text-gray-400">Track approvals, denials, and request health for your agent.</p>
            <button
              type="button"
              onClick={() => goTo('/monitor')}
              className="mt-4 flex items-center gap-2 text-sm font-semibold text-blue-400 hover:text-blue-300"
            >
              View dashboard <ArrowRight className="h-4 w-4" />
            </button>
          </div>

          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
            <Compass className="h-8 w-8 text-purple-400" />
            <h2 className="mt-4 text-lg font-semibold text-white">Test</h2>
            <p className="mt-2 text-sm text-gray-400">
              Generate test scenarios and evaluate guardrail performance before shipping updates.
            </p>
            <button
              type="button"
              onClick={() => goTo('/tests/create')}
              className="mt-4 flex items-center gap-2 text-sm font-semibold text-purple-400 hover:text-purple-300"
            >
              Create tests <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
};

export default AgentHome;

