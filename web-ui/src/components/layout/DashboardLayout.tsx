import React, { useEffect, useMemo, useState } from 'react';
import { Menu, ChevronDown, ChevronRight } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import Sidebar from '../Sidebar/Sidebar';
import { useAgentsContext } from '../../context/AgentsContext';

interface DashboardLayoutProps {
  children: React.ReactNode;
}

const pageLabels: Record<string, string> = {
  '': 'Overview',
  '/guardrails/create': 'Create Guardrail',
  '/guardrails/evaluate': 'Evaluate Guardrails',
  '/monitor': 'Monitor',
  '/tests/create': 'Create Test',
  '/api': 'API',
};

const DashboardLayout: React.FC<DashboardLayoutProps> = ({ children }) => {
  const { agentId = '' } = useParams<{ agentId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isAgentMenuOpen, setIsAgentMenuOpen] = useState(false);
  const { agents, currentAgentId, setCurrentAgentId, user } = useAgentsContext();

  useEffect(() => {
    if (agentId && agentId !== currentAgentId) {
      setCurrentAgentId(agentId);
    }
  }, [agentId, currentAgentId, setCurrentAgentId]);

  const currentAgent = useMemo(() => agents.find((agent) => agent.id === agentId) ?? agents[0], [agents, agentId]);

  const trailingPath = useMemo(() => {
    if (!agentId) {
      return '';
    }

    const afterAgent = location.pathname.replace(`/agents/${agentId}`, '');
    return afterAgent ?? '';
  }, [location.pathname, agentId]);

  const pageLabel = useMemo(() => pageLabels[trailingPath] ?? 'Overview', [trailingPath]);

  const handleAgentChange = (nextAgentId: string) => {
    if (!agentId) {
      navigate(`/agents/${nextAgentId}`);
      return;
    }

    if (nextAgentId === agentId) {
      setIsAgentMenuOpen(false);
      return;
    }

    const nextPath = trailingPath ? `/agents/${nextAgentId}${trailingPath}` : `/agents/${nextAgentId}`;
    setCurrentAgentId(nextAgentId);
    setIsAgentMenuOpen(false);
    navigate(nextPath);
  };

  const profileInitial = user.firstName.charAt(0).toUpperCase();

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      {/* Mobile menu button */}
      <div className="fixed left-4 top-4 z-40 lg:hidden">
        <button
          type="button"
          onClick={() => setIsSidebarOpen((prev) => !prev)}
          className="rounded-lg border border-gray-800 bg-gray-900 p-2 text-gray-300 hover:bg-gray-800"
        >
          <Menu className="h-5 w-5" />
        </button>
      </div>

      <Sidebar isOpen={isSidebarOpen} onToggle={() => setIsSidebarOpen(false)} />

      <div className="lg:ml-64">
        <header className="border-b border-gray-800/60 bg-gray-950/90 backdrop-blur">
          <div className="flex items-center justify-between px-6 py-5">
            <div className="flex flex-wrap items-center gap-2 text-sm text-gray-300">
              <button
                type="button"
                onClick={() => navigate('/dashboard')}
                className="font-medium text-gray-400 transition hover:text-white"
              >
                Agents
              </button>
              <ChevronRight className="h-4 w-4 text-gray-600" />
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setIsAgentMenuOpen((prev) => !prev)}
                  className="flex items-center gap-2 rounded-lg border border-gray-800 bg-gray-900 px-3 py-1.5 text-white hover:border-gray-700"
                >
                  <span className="font-semibold">{currentAgent?.name ?? 'Select agent'}</span>
                  <ChevronDown className={`h-4 w-4 transition ${isAgentMenuOpen ? 'rotate-180' : ''}`} />
                </button>
                {isAgentMenuOpen ? (
                  <div className="absolute left-0 z-30 mt-2 w-56 overflow-hidden rounded-xl border border-gray-800 bg-gray-950 shadow-xl">
                    {agents.map((agent) => (
                      <button
                        key={agent.id}
                        type="button"
                        onClick={() => handleAgentChange(agent.id)}
                        className={`block w-full px-4 py-3 text-left text-sm transition hover:bg-gray-900 ${
                          agent.id === agentId ? 'bg-gray-900 text-white' : 'text-gray-300'
                        }`}
                      >
                        <div className="font-semibold">{agent.name}</div>
                        <div className="text-xs text-gray-500">{agent.region}</div>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <ChevronRight className="h-4 w-4 text-gray-600" />
              <span className="font-medium text-white">{pageLabel}</span>
            </div>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-gray-800 text-sm font-semibold text-white shadow-lg"
              aria-label="Open settings"
            >
              {profileInitial}
            </button>
          </div>
        </header>
        <main className="min-h-screen bg-gray-950 pb-12 pt-8">{children}</main>
      </div>
    </div>
  );
};

export default DashboardLayout;

