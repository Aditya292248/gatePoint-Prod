import React, { createContext, useContext, useMemo, useState } from 'react';

export type AgentSummary = {
  id: string;
  name: string;
  description: string;
  region: string;
  status: 'Active' | 'Paused';
};

type UserProfile = {
  firstName: string;
};

type AgentsContextValue = {
  agents: AgentSummary[];
  currentAgentId: string;
  setCurrentAgentId: (agentId: string) => void;
  user: UserProfile;
};

const DEFAULT_AGENTS: AgentSummary[] = [
  {
    id: 'retail-assistant',
    name: 'Retail Assistant',
    description: 'Handles order approvals and discount recommendations.',
    region: 'us-east-1',
    status: 'Active',
  },
  {
    id: 'support-concierge',
    name: 'Support Concierge',
    description: 'Resolves support requests using the knowledge base.',
    region: 'us-west-2',
    status: 'Active',
  },
  {
    id: 'marketing-analyst',
    name: 'Marketing Analyst',
    description: 'Creates campaign briefings and monitors performance.',
    region: 'eu-central-1',
    status: 'Paused',
  },
];

const AgentsContext = createContext<AgentsContextValue | undefined>(undefined);

type AgentsProviderProps = {
  children: React.ReactNode;
};

export const AgentsProvider: React.FC<AgentsProviderProps> = ({ children }) => {
  const [currentAgentId, setCurrentAgentId] = useState<string>(DEFAULT_AGENTS[0]?.id ?? '');

  const value = useMemo<AgentsContextValue>(() => ({
    agents: DEFAULT_AGENTS,
    currentAgentId,
    setCurrentAgentId,
    user: {
      firstName: 'Nandini',
    },
  }), [currentAgentId]);

  return <AgentsContext.Provider value={value}>{children}</AgentsContext.Provider>;
};

export const useAgentsContext = () => {
  const context = useContext(AgentsContext);

  if (!context) {
    throw new Error('useAgentsContext must be used within an AgentsProvider');
  }

  return context;
};

