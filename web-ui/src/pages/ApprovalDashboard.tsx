import React, { useState, useEffect } from 'react';
import { Mail, Database, Search, Code, FileText } from 'lucide-react';
import DashboardNavbar from '../components/dashboard/Navbar';
import AgentList from '../components/dashboard/AgentList';
import ToolList from '../components/dashboard/ToolList';
import IntentHistory from '../components/dashboard/IntentHistory';
import AdminTokenSetup from '../components/dashboard/AdminTokenSetup';
import { dashboardApi } from '../services/dashboardApi';

const ApprovalDashboard = () => {
  const [selectedAgent, setSelectedAgent] = useState('');
  const [selectedTool, setSelectedTool] = useState('');
  const [agents, setAgents] = useState([]);
  const [toolCalls, setToolCalls] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hasAdminToken, setHasAdminToken] = useState(false);

  // Check for admin token on mount
  useEffect(() => {
    const token = localStorage.getItem('adminToken');
    setHasAdminToken(!!token);
    if (!token) {
      setLoading(false);
    }
  }, []);

  // Tool icon mapping
  const toolIconMap = {
    'gmail': Mail,
    'outlook': Mail,
    'notion': FileText,
    'postgres': Database,
    'mongodb': Database,
    'google': Search,
    'bing': Search,
    'stripe': Code,
    'slack': Code,
  };

  // Fetch agents on component mount
  useEffect(() => {
    const fetchAgents = async () => {
      try {
        setLoading(true);
        const response = await dashboardApi.getAgents();
        setAgents(response.agents);
        
        // Auto-select first agent if available
        if (response.agents.length > 0) {
          setSelectedAgent(response.agents[0].id);
        }
      } catch (err) {
        setError('Failed to load agents. Please check your admin token.');
        console.error('Error fetching agents:', err);
      } finally {
        setLoading(false);
      }
    };

    fetchAgents();
  }, []);

  // Fetch tool calls when agent changes
  useEffect(() => {
    if (selectedAgent) {
      const fetchToolCalls = async () => {
        try {
          const response = await dashboardApi.getAgentToolCalls(selectedAgent);
          setToolCalls(response.toolGroups);
          
          // Auto-select first tool if available
          const toolIds = Object.keys(response.toolGroups);
          if (toolIds.length > 0) {
            setSelectedTool(toolIds[0]);
          }
        } catch (err) {
          console.error('Error fetching tool calls:', err);
        }
      };

      fetchToolCalls();
    }
  }, [selectedAgent]);

  const handleAgentSelect = (agentId) => {
    setSelectedAgent(agentId);
    // Only reset tool selection if selecting a different agent
    if (selectedAgent !== agentId) {
      setSelectedTool('');
    }
  };

  const handleToolSelect = (toolId) => {
    setSelectedTool(toolId);
  };

  const handleApprove = async (intentId) => {
    try {
      await dashboardApi.approveToolCall(intentId);
      
      // Update local state
      setToolCalls(prev => ({
        ...prev,
        [selectedTool]: {
          ...prev[selectedTool],
          calls: prev[selectedTool].calls.map(call =>
            call.id === intentId ? { ...call, status: 'succeeded' } : call
          ),
          pendingCount: Math.max(0, prev[selectedTool].pendingCount - 1)
        }
      }));
    } catch (err) {
      console.error('Error approving tool call:', err);
    }
  };

  const handleDeny = async (intentId) => {
    try {
      await dashboardApi.denyToolCall(intentId);
      
      // Update local state
      setToolCalls(prev => ({
        ...prev,
        [selectedTool]: {
          ...prev[selectedTool],
          calls: prev[selectedTool].calls.map(call =>
            call.id === intentId ? { ...call, status: 'failed' } : call
          ),
          pendingCount: Math.max(0, prev[selectedTool].pendingCount - 1)
        }
      }));
    } catch (err) {
      console.error('Error denying tool call:', err);
    }
  };

  // Format tools for ToolList component
  const currentTools = selectedTool ? Object.entries(toolCalls).map(([toolId, data]) => ({
    id: toolId,
    name: toolId.charAt(0).toUpperCase() + toolId.slice(1),
    icon: toolIconMap[toolId] || Code,
    count: data.totalCount,
    pending: data.pendingCount
  })) : [];

  // Format intents for IntentHistory component
  const currentIntents = selectedTool && toolCalls[selectedTool] 
    ? toolCalls[selectedTool].calls 
    : [];

  const currentToolName = selectedTool 
    ? selectedTool.charAt(0).toUpperCase() + selectedTool.slice(1)
    : '';

  const handleTokenSet = (token) => {
    setHasAdminToken(true);
    setLoading(true);
    setError('');
  };

  // Show admin token setup if no token
  if (!hasAdminToken) {
    return <AdminTokenSetup onTokenSet={handleTokenSet} />;
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-950 text-white flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-purple-500 mx-auto mb-4"></div>
          <p className="text-gray-400">Loading dashboard...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gray-950 text-white flex items-center justify-center">
        <div className="text-center">
          <div className="text-red-400 mb-4">⚠️ {error}</div>
          <p className="text-gray-400">Please check your admin token and try again.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      <DashboardNavbar />
      
      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Agents Row */}
        <AgentList
          agents={agents}
          selectedAgent={selectedAgent}
          onSelect={handleAgentSelect}
        />

        {/* Two Column Layout */}
        <div className="grid grid-cols-12 gap-6">
          {/* Left Column - Tools List */}
          <div className="col-span-3">
            <ToolList
              tools={currentTools}
              selectedTool={selectedTool}
              onSelect={handleToolSelect}
            />
          </div>

          {/* Right Column - Chat-style Intent History */}
          <div className="col-span-9">
            <IntentHistory
              intents={currentIntents}
              selectedTool={selectedTool}
              toolName={currentToolName}
              onApprove={handleApprove}
              onDeny={handleDeny}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default ApprovalDashboard;
