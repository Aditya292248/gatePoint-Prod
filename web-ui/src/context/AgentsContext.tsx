import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { dashboardApi, type DashboardAgent } from '../services/dashboardApi';
import { useAuth } from './AuthContext';

type AgentsContextValue = {
  agents: DashboardAgent[];
  currentAgentId: string;
  setCurrentAgentId: (agentId: string) => void;
  refreshAgents: () => Promise<DashboardAgent[]>;
  createAgent: (payload?: { name?: string }) => Promise<DashboardAgent>;
  deleteAgent: (agentId: string) => Promise<void>;
  isLoading: boolean;
  error: string;
};

const AgentsContext = createContext<AgentsContextValue | undefined>(undefined);

type AgentsProviderProps = {
  children: React.ReactNode;
};

export const AgentsProvider: React.FC<AgentsProviderProps> = ({ children }) => {
  const { isAuthenticated } = useAuth();
  const [agents, setAgents] = useState<DashboardAgent[]>([]);
  const [currentAgentId, setCurrentAgentIdState] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const refreshAgents = useCallback(async () => {
    if (!isAuthenticated) {
      setAgents([]);
      setCurrentAgentIdState('');
      setError('');
      return [];
    }

    setIsLoading(true);

    try {
      const response = await dashboardApi.getAgents();
      setAgents(response.agents);
      setCurrentAgentIdState((prev) => {
        if (response.agents.length === 0) {
          return '';
        }

        if (prev && response.agents.some((agent) => agent.id === prev)) {
          return prev;
        }

        return response.agents[0].id;
      });
      setError('');
      return response.agents;
    } catch (err) {
      console.error('Failed to load agents', err);
      setAgents([]);
      setCurrentAgentIdState('');
      const message = err instanceof Error ? err.message : 'Failed to load agents';
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated]);

  React.useEffect(() => {
    if (isAuthenticated) {
      void refreshAgents();
    } else {
      setAgents([]);
      setCurrentAgentIdState('');
      setError('');
    }
  }, [isAuthenticated, refreshAgents]);

  const setCurrentAgentId = useCallback(
    (agentId: string) => {
      setCurrentAgentIdState((prev) => {
        if (prev === agentId) {
          return prev;
        }

        return agents.some((agent) => agent.id === agentId) ? agentId : prev;
      });
    },
    [agents],
  );

  const createAgent = useCallback(
    async (payload: { name?: string } = {}) => {
      if (!isAuthenticated) {
        throw new Error('You must be signed in to create an agent.');
      }

      const response = await dashboardApi.createAgent(payload);
      setAgents((prev) => [response.agent, ...prev]);
      setCurrentAgentIdState(response.agent.id);
      return response.agent;
    },
    [isAuthenticated],
  );

  const deleteAgent = useCallback(
    async (agentId: string) => {
      if (!isAuthenticated) {
        throw new Error('You must be signed in to delete an agent.');
      }

      await dashboardApi.deleteAgent(agentId);
      await refreshAgents();
    },
    [isAuthenticated, refreshAgents],
  );

  const value = useMemo(
    () => ({
      agents,
      currentAgentId,
      setCurrentAgentId,
      refreshAgents,
      createAgent,
      deleteAgent,
      isLoading,
      error,
    }),
    [agents, currentAgentId, setCurrentAgentId, refreshAgents, createAgent, deleteAgent, isLoading, error],
  );

  return <AgentsContext.Provider value={value}>{children}</AgentsContext.Provider>;
};

export const useAgentsContext = () => {
  const context = useContext(AgentsContext);

  if (!context) {
    throw new Error('useAgentsContext must be used within an AgentsProvider');
  }

  return context;
};
