import React from 'react';
import { Bot, Clock, Plus } from 'lucide-react';
import type { DashboardAgent } from '../../services/dashboardApi';

type AgentListProps = {
  agents: DashboardAgent[];
  selectedAgent: string;
  onSelect: (agentId: string) => void;
  onCreateAgent?: () => void;
  isCreatingAgent?: boolean;
};

const AgentList: React.FC<AgentListProps> = ({ agents, selectedAgent, onSelect, onCreateAgent, isCreatingAgent }) => {
  return (
    <div className="mb-8">
      <div className="flex items-center justify-between gap-4 mb-4">
        <h2 className="text-2xl font-bold bg-gradient-to-r from-purple-400 to-blue-400 bg-clip-text text-transparent">
          Active Agents
        </h2>
        {onCreateAgent && (
          <button
            type="button"
            onClick={onCreateAgent}
            disabled={isCreatingAgent}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
              isCreatingAgent
                ? 'bg-gray-800 text-gray-400 cursor-not-allowed'
                : 'bg-purple-600/90 hover:bg-purple-600 text-white'
            }`}
          >
            <Plus className="w-4 h-4" />
            {isCreatingAgent ? 'Creating...' : 'Create agent'}
          </button>
        )}
      </div>
      {agents.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/60 p-8 text-center text-sm text-gray-400">
          No agents yet. Create your first agent to start routing tool calls through the gateway.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {agents.map((agent) => (
            <button
              key={agent.id}
              onClick={() => onSelect(agent.id)}
              className={`relative p-4 rounded-xl border transition-all ${
                selectedAgent === agent.id
                  ? 'border-purple-500 bg-purple-500/10'
                  : 'border-gray-800 bg-gray-900 hover:border-gray-700'
              }`}
            >
              <div className="flex items-center gap-3 mb-3">
                <div className={`w-12 h-12 rounded-lg bg-gradient-to-br ${agent.color} flex items-center justify-center`}>
                  <Bot className="w-6 h-6 text-white" />
                </div>
                <div className="text-left">
                  <div className="font-semibold text-white">{agent.name}</div>
                  <div className="text-xs text-gray-500">{agent.id}</div>
                </div>
              </div>
              <div className="flex items-center justify-between">
                <span
                  className={`text-xs px-2 py-1 rounded ${
                    agent.status === 'registered'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-yellow-500/10 text-yellow-300'
                  }`}
                >
                  {agent.status === 'registered' ? 'Registered' : 'Needs setup'}
                </span>
                {agent.pendingCount > 0 && (
                  <span className="flex items-center gap-1 text-xs text-yellow-400">
                    <Clock className="w-3 h-3" />
                    {agent.pendingCount} pending
                  </span>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default AgentList;
