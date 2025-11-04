import React, { useEffect, useMemo, useState } from 'react';
import { Menu, ChevronDown, ChevronRight } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import Sidebar from '../Sidebar/Sidebar';
import { useAgentsContext } from '../../context/AgentsContext';
import { useAuth } from '../../context/AuthContext';
import GatepointBrand from '../ui/GatepointBrand';

interface DashboardLayoutProps {
  children: React.ReactNode;
}

const pageLabels: Record<string, string> = {
  '': 'Overview',
  '/guardrails/create': 'Create Guardrail',
  '/guardrails/evaluate': 'Evaluate Guardrails',
  '/monitor': 'Monitor',
  '/tests/create': 'Create Test',
  '/settings': 'Agent Settings',
};

const DashboardLayout: React.FC<DashboardLayoutProps> = ({ children }) => {
  const { agentId = '' } = useParams<{ agentId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isAgentMenuOpen, setIsAgentMenuOpen] = useState(false);
  const { agents, currentAgentId, setCurrentAgentId, isLoading } = useAgentsContext();
  const { user } = useAuth();
  const tenantName = user?.tenantName || 'Tenant';

  useEffect(() => {
    if (agentId && agentId !== currentAgentId) {
      setCurrentAgentId(agentId);
    }
  }, [agentId, currentAgentId, setCurrentAgentId]);

  const hasAgents = agents.length > 0;
  const currentAgent = useMemo(
    () => (hasAgents ? agents.find((agent) => agent.id === agentId) ?? agents[0] : undefined),
    [agents, agentId, hasAgents],
  );

  const trailingPath = useMemo(() => {
    if (!agentId) {
      return '';
    }

    const afterAgent = location.pathname.replace(`/agents/${agentId}`, '');
    return afterAgent ?? '';
  }, [location.pathname, agentId]);

  const pageLabel = useMemo(() => pageLabels[trailingPath] ?? 'Overview', [trailingPath]);

  const handleAgentChange = (nextAgentId: string) => {
    if (!hasAgents) {
      setIsAgentMenuOpen(false);
      return;
    }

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

  const profileInitial =
    user?.displayName?.charAt(0).toUpperCase() || user?.email?.charAt(0).toUpperCase() || 'A';

  return (
    <div className="min-h-screen bg-gp-background text-white">
      {/* Mobile menu button */}
      <div className="fixed left-4 top-4 z-40 lg:hidden">
        <button
          type="button"
          onClick={() => setIsSidebarOpen((prev) => !prev)}
          className="rounded-lg border border-gp-muted/60 bg-[#0e0e0e] p-2 text-gray-300 transition hover:border-gp-primary/40 hover:text-white"
        >
          <Menu className="h-5 w-5" />
        </button>
      </div>

      <Sidebar isOpen={isSidebarOpen} onToggle={() => setIsSidebarOpen(false)} />

      <div className="lg:ml-64">
        <header className="border-b border-gp-muted/60 bg-gp-background/90 backdrop-blur">
          <div className="flex flex-col gap-4 px-6 py-5 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
              <button
                type="button"
                onClick={() => navigate('/dashboard')}
                className="inline-flex items-center gap-3 text-left text-white transition hover:text-gp-primary"
              >
                <GatepointBrand compact subtitle="Agent workspace" />
              </button>
              <div className="flex flex-wrap items-center gap-2 text-sm text-gray-400">
                <span className="font-semibold text-white">{tenantName}</span>
                <ChevronRight className="h-4 w-4 text-gray-600" />
                <button
                  type="button"
                  onClick={() => navigate('/dashboard')}
                  className="font-medium text-gray-400 transition hover:text-gp-primary"
                >
                  Agents
                </button>
                <ChevronRight className="h-4 w-4 text-gray-600" />
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => hasAgents && setIsAgentMenuOpen((prev) => !prev)}
                    disabled={!hasAgents}
                    className={`flex items-center gap-2 rounded-lg border border-gp-muted/60 bg-[#0e0e0e] px-3 py-1.5 text-white transition ${
                      hasAgents ? 'hover:border-gp-primary/40' : 'cursor-not-allowed opacity-60'
                    }`}
                  >
                    <span className="font-semibold">
                      {isLoading ? 'Loading agents…' : currentAgent?.name ?? 'No agents available'}
                    </span>
                    {hasAgents ? (
                      <ChevronDown className={`h-4 w-4 transition ${isAgentMenuOpen ? 'rotate-180' : ''}`} />
                    ) : null}
                  </button>
                  {isAgentMenuOpen ? (
                    <div className="absolute left-0 z-30 mt-2 w-56 overflow-hidden rounded-xl border border-gp-muted/60 bg-[#070707] shadow-[0_20px_60px_-40px_rgba(0,0,0,0.9)]">
                      {isLoading ? (
                        <div className="px-4 py-3 text-sm text-gray-400">Fetching agents…</div>
                      ) : hasAgents ? (
                        agents.map((agent) => (
                          <button
                            key={agent.id}
                            type="button"
                            onClick={() => handleAgentChange(agent.id)}
                            className={`block w-full px-4 py-3 text-left text-sm transition ${
                              agent.id === agentId
                                ? 'bg-gp-primary/10 text-white'
                                : 'text-gray-300 hover:bg-[#0e0e0e]'
                            }`}
                          >
                            <div className="font-semibold">{agent.name}</div>
                            <div className="text-xs text-gray-500">{agent.name || agent.id}</div>
                          </button>
                        ))
                      ) : (
                        <div className="px-4 py-3 text-sm text-gray-500">Create an agent to get started.</div>
                      )}
                    </div>
                  ) : null}
                </div>
                <ChevronRight className="h-4 w-4 text-gray-600" />
                <span className="font-medium text-white">{pageLabel}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="flex h-10 w-10 items-center justify-center rounded-full border border-gp-primary/30 bg-[#0e0e0e] text-sm font-semibold text-white shadow-[0_18px_40px_-28px_rgba(0,0,0,0.8)]"
              aria-label="Open settings"
            >
              {profileInitial}
            </button>
          </div>
        </header>
        <main className="min-h-screen bg-gp-background pb-12 pt-8">{children}</main>
      </div>
    </div>
  );
};

export default DashboardLayout;

