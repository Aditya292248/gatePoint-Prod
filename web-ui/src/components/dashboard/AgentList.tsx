import React, { useState, useRef, useEffect } from 'react';
import { Bot, Clock, Plus, ChevronDown, Check, Zap, Users, Activity } from 'lucide-react';
import type { DashboardAgent } from '../../services/dashboardApi';

type AgentListProps = {
  agents: DashboardAgent[];
  selectedAgent: string;
  onSelect: (agentId: string) => void;
  onCreateAgent?: () => void;
  isCreatingAgent?: boolean;
};

const AgentList: React.FC<AgentListProps> = ({ agents, selectedAgent, onSelect, onCreateAgent, isCreatingAgent }) => {
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const selectedAgentData = agents.find(agent => agent.id === selectedAgent);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleAgentSelect = (agentId: string) => {
    onSelect(agentId);
    setIsDropdownOpen(false);
  };

  return (
    <div className="mb-8">
      {/* Modern Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center shadow-lg shadow-purple-500/25">
            <Users className="w-5 h-5 text-white" />
          </div>
          <div>
            <h2 className="text-2xl font-bold text-white">Agents</h2>
            <p className="text-sm text-gray-400">Manage your AI agents and their policies</p>
          </div>
        </div>
        {onCreateAgent && (
          <button
            type="button"
            onClick={onCreateAgent}
            disabled={isCreatingAgent}
            className={`group flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all duration-200 shadow-lg ${
              isCreatingAgent
                ? 'bg-gray-800 text-gray-400 cursor-not-allowed'
                : 'bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-700 hover:to-blue-700 text-white hover:shadow-purple-500/25 transform hover:scale-105'
            }`}
          >
            <Plus className="w-4 h-4 group-hover:rotate-90 transition-transform duration-200" />
            {isCreatingAgent ? 'Creating...' : 'New Agent'}
          </button>
        )}
      </div>

      {/* Agent Selection Dropdown */}
      <div className="relative" ref={dropdownRef}>
        <button
          onClick={() => setIsDropdownOpen(!isDropdownOpen)}
          className="w-full group flex items-center justify-between p-5 bg-white/5 backdrop-blur-sm border border-white/10 rounded-2xl hover:border-white/20 hover:bg-white/10 transition-all duration-300 shadow-lg hover:shadow-2xl hover:shadow-purple-500/10"
        >
          <div className="flex items-center gap-4">
            {selectedAgentData ? (
              <>
                <div className={`w-12 h-12 rounded-2xl bg-gradient-to-br ${selectedAgentData.color} flex items-center justify-center shadow-lg ring-2 ring-white/10`}>
                  <Bot className="w-6 h-6 text-white" />
                </div>
                <div className="text-left">
                  <div className="font-bold text-white text-lg">{selectedAgentData.name}</div>
                  <div className="text-sm text-gray-400 font-mono">{selectedAgentData.id}</div>
                </div>
                <div className="flex items-center gap-3">
                  <span
                    className={`text-sm px-3 py-1.5 rounded-full font-medium ${
                      selectedAgentData.status === 'registered'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-lg shadow-emerald-500/10'
                        : 'bg-yellow-500/20 text-yellow-300 border border-yellow-500/40 shadow-lg shadow-yellow-500/10'
                    }`}
                  >
                    {selectedAgentData.status === 'registered' ? '✓ Active' : '⚠ Setup Required'}
                  </span>
                  {selectedAgentData.pendingCount > 0 && (
                    <span className="flex items-center gap-1.5 text-sm text-orange-300 bg-orange-500/20 px-3 py-1.5 rounded-full border border-orange-500/40 shadow-lg shadow-orange-500/10 font-medium">
                      <Activity className="w-4 h-4" />
                      {selectedAgentData.pendingCount} pending
                    </span>
                  )}
                </div>
              </>
            ) : (
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-gray-800/50 flex items-center justify-center border border-gray-700/50">
                  <Bot className="w-6 h-6 text-gray-400" />
                </div>
                <div className="text-left">
                  <div className="font-bold text-gray-300 text-lg">Select an agent</div>
                  <div className="text-sm text-gray-500">Choose an agent to manage</div>
                </div>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            {selectedAgentData && (
              <div className="text-xs text-gray-400 bg-gray-800/50 px-2 py-1 rounded-lg">
                {agents.length} total
              </div>
            )}
            <ChevronDown className={`w-5 h-5 text-gray-400 transition-all duration-300 ${isDropdownOpen ? 'rotate-180 text-purple-400' : 'group-hover:text-white'}`} />
          </div>
        </button>

        {/* Enhanced Dropdown Menu */}
        {isDropdownOpen && (
          <div className="absolute top-full left-0 right-0 mt-3 bg-gray-900/95 backdrop-blur-xl border border-white/10 rounded-2xl shadow-2xl shadow-black/50 z-50 overflow-hidden animate-in slide-in-from-top-2 duration-200">
            {agents.length === 0 ? (
              <div className="p-8 text-center">
                <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-gray-800 to-gray-900 flex items-center justify-center mx-auto mb-4 border border-gray-700/50">
                  <Bot className="w-10 h-10 text-gray-400" />
                </div>
                <h3 className="font-bold text-white text-lg mb-2">No agents yet</h3>
                <p className="text-gray-400 mb-6">Create your first agent to get started with Conduit</p>
                {onCreateAgent && (
                  <button
                    onClick={onCreateAgent}
                    className="inline-flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-purple-600 to-purple-700 hover:from-purple-700 hover:to-purple-800 text-white rounded-xl text-sm font-semibold transition-all duration-200 shadow-lg hover:shadow-purple-500/25 transform hover:scale-105"
                  >
                    <Plus className="w-4 h-4" />
                    Create Your First Agent
                  </button>
                )}
              </div>
            ) : (
              <div className="max-h-96 overflow-y-auto custom-scrollbar">
                <div className="p-2">
                  {agents.map((agent, index) => (
                    <button
                      key={agent.id}
                      onClick={() => handleAgentSelect(agent.id)}
                      className={`w-full group flex items-center gap-4 p-4 rounded-xl hover:bg-white/10 transition-all duration-200 ${
                        selectedAgent === agent.id 
                          ? 'bg-purple-500/20 border border-purple-500/30 shadow-lg shadow-purple-500/10' 
                          : 'hover:border-white/10'
                      }`}
                      style={{ animationDelay: `${index * 50}ms` }}
                    >
                      <div className={`w-12 h-12 rounded-2xl bg-gradient-to-br ${agent.color} flex items-center justify-center shadow-lg ring-2 ring-white/10`}>
                        <Bot className="w-6 h-6 text-white" />
                      </div>
                      <div className="flex-1 text-left">
                        <div className="font-bold text-white text-lg">{agent.name}</div>
                        <div className="text-sm text-gray-400 font-mono">{agent.id}</div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span
                          className={`text-sm px-3 py-1.5 rounded-full font-medium ${
                            agent.status === 'registered'
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                              : 'bg-yellow-500/20 text-yellow-300 border border-yellow-500/40'
                          }`}
                        >
                          {agent.status === 'registered' ? '✓ Active' : '⚠ Setup'}
                        </span>
                        {agent.pendingCount > 0 && (
                          <span className="flex items-center gap-1.5 text-sm text-orange-300 bg-orange-500/20 px-3 py-1.5 rounded-full border border-orange-500/40 font-medium">
                            <Activity className="w-4 h-4" />
                            {agent.pendingCount}
                          </span>
                        )}
                        {selectedAgent === agent.id && (
                          <div className="w-6 h-6 rounded-full bg-purple-500 flex items-center justify-center">
                            <Check className="w-4 h-4 text-white" />
                          </div>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Quick Stats */}
      {agents.length > 0 && (
        <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-gray-900/30 backdrop-blur-sm border border-gray-800/30 rounded-xl p-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-blue-500/20 flex items-center justify-center">
                <Users className="w-4 h-4 text-blue-400" />
              </div>
              <div>
                <div className="text-lg font-bold text-white">{agents.length}</div>
                <div className="text-xs text-gray-400">Total Agents</div>
              </div>
            </div>
          </div>
          <div className="bg-gray-900/30 backdrop-blur-sm border border-gray-800/30 rounded-xl p-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/20 flex items-center justify-center">
                <Zap className="w-4 h-4 text-emerald-400" />
              </div>
              <div>
                <div className="text-lg font-bold text-white">
                  {agents.filter(a => a.status === 'registered').length}
                </div>
                <div className="text-xs text-gray-400">Active</div>
              </div>
            </div>
          </div>
          <div className="bg-gray-900/30 backdrop-blur-sm border border-gray-800/30 rounded-xl p-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-orange-500/20 flex items-center justify-center">
                <Clock className="w-4 h-4 text-orange-400" />
              </div>
              <div>
                <div className="text-lg font-bold text-white">
                  {agents.reduce((sum, agent) => sum + agent.pendingCount, 0)}
                </div>
                <div className="text-xs text-gray-400">Pending</div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AgentList;
