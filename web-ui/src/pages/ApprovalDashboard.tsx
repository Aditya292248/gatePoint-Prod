import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Mail, Database, Search, Code, FileText, Volume2, Loader2 } from 'lucide-react';
import DashboardNavbar from '../components/dashboard/Navbar';
import AgentList from '../components/dashboard/AgentList';
import ToolList from '../components/dashboard/ToolList';
import IntentHistory from '../components/dashboard/IntentHistory';
import AdminTokenSetup from '../components/dashboard/AdminTokenSetup';
import { dashboardApi } from '../services/dashboardApi';
import { getAdminTokenCookie, refreshAdminTokenCookie } from '../utils/adminToken';
import useVoiceDashboardAssistant from '../hooks/useVoiceDashboardAssistant';
import DashboardAssistantChat from '../components/dashboard/DashboardAssistantChat';
import useDashboardAssistantChat, {
  AssistantQuickAction,
  SendMessageOptions,
} from '../hooks/useDashboardAssistantChat';

const ApprovalDashboard = () => {
  const initialAdminToken = typeof document !== 'undefined' ? getAdminTokenCookie() : '';

  const [adminToken, setAdminToken] = useState(initialAdminToken);
  const [selectedAgent, setSelectedAgent] = useState('');
  const [selectedTool, setSelectedTool] = useState('');
  const [agents, setAgents] = useState([]);
  const [toolCalls, setToolCalls] = useState({});
  const [loading, setLoading] = useState(() => initialAdminToken.length > 0);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState({
    activitySummary: '',
    approvalSummary: '',
    unreadCount: 0,
    pendingCount: 0,
    unreadAgents: 0,
    pendingAgents: 0,
    fetchedAt: '',
  });
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryNarrating, setSummaryNarrating] = useState(false);
  const [narratingIntentId, setNarratingIntentId] = useState('');
  const [assistantMode, setAssistantMode] = useState<'chat' | 'legacy'>('chat');
  const hasAdminToken = adminToken.length > 0;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playbackResolverRef = useRef<(() => void) | null>(null);
  const playbackRejectRef = useRef<((reason?: unknown) => void) | null>(null);

  const stopAudioPlayback = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
      audio.onended = null;
      audio.onerror = null;
      audioRef.current = null;
    }

    if (playbackResolverRef.current) {
      playbackResolverRef.current();
    }

    playbackResolverRef.current = null;
    playbackRejectRef.current = null;
  }, []);

  const playAudioFromBase64 = useCallback(
    (base64Audio: string) => {
      if (!base64Audio) {
        return Promise.resolve();
      }

      stopAudioPlayback();

      return new Promise<void>((resolve, reject) => {
        const audio = new Audio(`data:audio/mpeg;base64,${base64Audio}`);
        audioRef.current = audio;
        playbackResolverRef.current = resolve;
        playbackRejectRef.current = reject;

        audio.onended = () => {
          if (audioRef.current === audio) {
            audioRef.current = null;
          }

          const resolveFn = playbackResolverRef.current;
          playbackResolverRef.current = null;
          playbackRejectRef.current = null;

          if (resolveFn) {
            resolveFn();
          } else {
            resolve();
          }
        };

        audio.onerror = () => {
          if (audioRef.current === audio) {
            audioRef.current = null;
          }

          const rejectFn = playbackRejectRef.current;
          playbackResolverRef.current = null;
          playbackRejectRef.current = null;

          if (rejectFn) {
            rejectFn(new Error('Audio playback failed'));
          } else {
            resolve();
          }
        };

        audio
          .play()
          .catch((error) => {
            const rejectFn = playbackRejectRef.current;
            playbackResolverRef.current = null;
            playbackRejectRef.current = null;

            if (rejectFn) {
              rejectFn(error);
            } else {
              resolve();
            }
          });
      });
    },
    [stopAudioPlayback],
  );

  const fetchSummary = useCallback(async () => {
    try {
      setSummaryLoading(true);
      const response = await dashboardApi.getDashboardSummary();
      setSummary({
        ...response,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('Error fetching dashboard summary:', err);
    } finally {
      setSummaryLoading(false);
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

  // Fetch agents once an admin token is available
  useEffect(() => {
    if (!adminToken) {
      return;
    }

    const tokenFromCookie = refreshAdminTokenCookie();
    if (!tokenFromCookie) {
      setAdminToken('');
      return;
    }

    if (tokenFromCookie !== adminToken) {
      setAdminToken(tokenFromCookie);
      return;
    }

    let isActive = true;

    const fetchAgents = async () => {
      try {
        setLoading(true);
        setError('');
        const response = await dashboardApi.getAgents();
        if (!isActive) {
          return;
        }

        setAgents(response.agents);

        if (response.agents.length > 0) {
          setSelectedAgent(response.agents[0].id);
        } else {
          setSelectedAgent('');
          setToolCalls({});
          setSelectedTool('');
        }
      } catch (err) {
        if (!isActive) {
          return;
        }

        console.error('Error fetching agents:', err);

        if (err instanceof Error && err.message.includes('No admin token')) {
          setAdminToken('');
          setError('');
        } else {
          setError('Failed to load agents. Please check your admin token.');
        }
      } finally {
        if (isActive) {
          setLoading(false);
        }
      }
    };

    fetchAgents();

    return () => {
      isActive = false;
    };
  }, [adminToken]);

  useEffect(() => {
    if (adminToken) {
      fetchSummary();
    }
  }, [adminToken, fetchSummary]);

  useEffect(() => {
    if (!adminToken) {
      setAgents([]);
      setToolCalls({});
      setSelectedAgent('');
      setSelectedTool('');
      setError('');
      setLoading(false);
    }
  }, [adminToken]);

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
      setToolCalls(prev => {
        const current = prev[selectedTool];
        if (!current) {
          return prev;
        }

        const updatedCalls = current.calls.map(call =>
          call.id === intentId ? { ...call, status: 'succeeded', read: true } : call
        );

        const unreadCount = updatedCalls.filter(call => !call.read).length;

        return {
          ...prev,
          [selectedTool]: {
            ...current,
            calls: updatedCalls,
            pendingCount: Math.max(0, current.pendingCount - 1),
            unreadCount,
          }
        };
      });

      await fetchSummary();
    } catch (err) {
      console.error('Error approving tool call:', err);
    }
  };

  const handleDeny = async (intentId) => {
    try {
      await dashboardApi.denyToolCall(intentId);

      // Update local state
      setToolCalls(prev => {
        const current = prev[selectedTool];
        if (!current) {
          return prev;
        }

        const updatedCalls = current.calls.map(call =>
          call.id === intentId ? { ...call, status: 'failed', read: true } : call
        );

        const unreadCount = updatedCalls.filter(call => !call.read).length;

        return {
          ...prev,
          [selectedTool]: {
            ...current,
            calls: updatedCalls,
            pendingCount: Math.max(0, current.pendingCount - 1),
            unreadCount,
          }
        };
      });

      await fetchSummary();
    } catch (err) {
      console.error('Error denying tool call:', err);
    }
  };

  const handleAgentWideReadChange = async (shouldMarkRead) => {
    if (!selectedAgent) {
      return;
    }

    try {
      await dashboardApi.setAgentIntentReadStatus(selectedAgent, shouldMarkRead);

      setToolCalls(prev => {
        const nextState = {};

        Object.entries(prev).forEach(([toolId, current]) => {
          const updatedCalls = current.calls.map(call => ({
            ...call,
            read: shouldMarkRead,
          }));

          nextState[toolId] = {
            ...current,
            calls: updatedCalls,
            unreadCount: shouldMarkRead ? 0 : updatedCalls.length,
          };
        });

        return nextState;
      });

      await fetchSummary();
    } catch (err) {
      console.error('Error updating agent intent read status:', err);
    }
  };

  const handleMarkAllRead = async (shouldMarkRead) => {
    if (!selectedAgent || !selectedTool) {
      return;
    }

    try {
      await dashboardApi.setAgentIntentReadStatus(selectedAgent, shouldMarkRead, selectedTool);

      setToolCalls(prev => {
        const current = prev[selectedTool];
        if (!current) {
          return prev;
        }

        const updatedCalls = current.calls.map(call => ({
          ...call,
          read: shouldMarkRead,
        }));

        const unreadCount = shouldMarkRead ? 0 : updatedCalls.length;

        return {
          ...prev,
          [selectedTool]: {
            ...current,
            calls: updatedCalls,
            unreadCount,
          }
        };
      });

      await fetchSummary();
    } catch (err) {
      console.error('Error updating intent read status:', err);
    }
  };

  const handleToggleIntentRead = async (intentId, shouldMarkRead) => {
    if (!selectedTool) {
      return;
    }

    try {
      await dashboardApi.setIntentReadStatus(intentId, shouldMarkRead);

      setToolCalls(prev => {
        const current = prev[selectedTool];
        if (!current) {
          return prev;
        }

        const updatedCalls = current.calls.map(call =>
          call.id === intentId ? { ...call, read: shouldMarkRead } : call
        );

        const unreadCount = updatedCalls.filter(call => !call.read).length;

        return {
          ...prev,
          [selectedTool]: {
            ...current,
            calls: updatedCalls,
            unreadCount,
          }
        };
      });

      await fetchSummary();
    } catch (err) {
      console.error('Error toggling intent read status:', err);
    }
  };

  const activitySummaryText = summary.activitySummary || 'No new agent activity since your last visit.';
  const approvalSummaryText = summary.approvalSummary || 'No actions require your approval right now.';

  const handleNarrateSummary = useCallback(async () => {
    if (summaryLoading || summaryNarrating) {
      return;
    }

    try {
      setSummaryNarrating(true);
      const response = await dashboardApi.narrateSummary(activitySummaryText, approvalSummaryText);
      await playAudioFromBase64(response.audio_base64);
    } catch (err) {
      console.error('Error narrating dashboard summary:', err);
    } finally {
      setSummaryNarrating(false);
    }
  }, [
    activitySummaryText,
    approvalSummaryText,
    playAudioFromBase64,
    summaryLoading,
    summaryNarrating,
  ]);

  const handleNarrateIntent = useCallback(
    async (intentId: string) => {
      if (!intentId) {
        return;
      }

      try {
        setNarratingIntentId(intentId);
        const response = await dashboardApi.narrateIntent(intentId);
        await playAudioFromBase64(response.audio_base64);
      } catch (err) {
        console.error('Error narrating intent:', err);
      } finally {
        setNarratingIntentId('');
      }
    },
    [playAudioFromBase64],
  );

  const {
    messages: assistantMessages,
    quickActions: serverQuickActions,
    isStreaming: assistantStreaming,
    conversationId,
    sendMessage: sendAssistantMessage,
    resetConversation: resetAssistantConversation,
    triggerQuickAction,
  } = useDashboardAssistantChat({
    enabled: hasAdminToken && !loading,
    playAudioFromBase64,
    stopAudioPlayback,
    onLegacySummary: handleNarrateSummary,
    onNarrateIntent: handleNarrateIntent,
  });

  const handleSendAssistantMessage = useCallback(
    async (message: string, options?: SendMessageOptions) => {
      setAssistantMode('chat');
      await sendAssistantMessage(message, options);
    },
    [sendAssistantMessage],
  );

  const handleAssistantQuickAction = useCallback(
    async (action: AssistantQuickAction) => {
      if (action.kind === 'chat') {
        setAssistantMode('chat');
      }
      await triggerQuickAction(action);
    },
    [triggerQuickAction],
  );

  const truncateLabel = useCallback((value: string, max = 36) => {
    if (!value) {
      return 'intent';
    }
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  }, []);

  const stopNarration = useCallback(() => {
    stopAudioPlayback();
    setSummaryNarrating(false);
    setNarratingIntentId('');
  }, [stopAudioPlayback]);

  useEffect(() => {
    return () => {
      stopNarration();
    };
  }, [stopNarration]);

  useVoiceDashboardAssistant({
    enabled: hasAdminToken && !loading,
    onTranscript: (transcript: string) => {
      const normalized = transcript.trim();
      if (!normalized) {
        return;
      }

      void handleSendAssistantMessage(normalized, { source: 'voice' });
    },
  });

  // Format tools for ToolList component
  const currentTools = Object.entries(toolCalls).map(([toolId, data]) => ({
    id: toolId,
    name: toolId.charAt(0).toUpperCase() + toolId.slice(1),
    icon: toolIconMap[toolId] || Code,
    count: data.totalCount,
    pending: data.pendingCount,
    unread: data.unreadCount ?? data.calls.filter(call => !call.read).length,
  }));

  // Format intents for IntentHistory component
  const currentIntents = selectedTool && toolCalls[selectedTool]
    ? toolCalls[selectedTool].calls
    : [];

  const defaultQuickActions = useMemo<AssistantQuickAction[]>(() => {
    const actions: AssistantQuickAction[] = [];

    if (summary.unreadCount > 0) {
      actions.push({
        id: 'local-summarize-unread',
        label: 'Summarize unread intents',
        kind: 'chat',
        message: 'Summarize the unread intents and highlight anything urgent.',
      });
    }

    if (summary.pendingCount > 0) {
      actions.push({
        id: 'local-review-pending',
        label: 'Review pending approvals',
        kind: 'chat',
        message: 'Walk me through the pending approvals that still need attention.',
      });
    }

    if (currentIntents.length > 0) {
      const topIntent = currentIntents[0];
      const label = truncateLabel(topIntent.intent || topIntent.toolId || topIntent.id);
      actions.push({
        id: `local-intent-${topIntent.id}`,
        label: `Narrate ${label}`,
        kind: 'narrate_intent',
        intent_id: topIntent.id,
      });
    }

    actions.push({
      id: 'local-play-summary',
      label: 'Play legacy summary',
      kind: 'narrate_summary',
    });

    return actions;
  }, [currentIntents, summary.pendingCount, summary.unreadCount, truncateLabel]);

  const quickActions = useMemo(() => {
    const merged = new Map<string, AssistantQuickAction>();
    defaultQuickActions.forEach((action) => merged.set(action.id, action));
    serverQuickActions.forEach((action) => merged.set(action.id, action));
    return Array.from(merged.values()).slice(0, 8);
  }, [defaultQuickActions, serverQuickActions]);

  const currentToolName = selectedTool
    ? selectedTool.charAt(0).toUpperCase() + selectedTool.slice(1)
    : '';

  const selectedAgentDetails = agents.find(agent => agent.id === selectedAgent);
  const selectedAgentDisplayName = selectedAgentDetails?.name || selectedAgent;

  const handleTokenSet = (token: string) => {
    setAdminToken(token);
    setAgents([]);
    setToolCalls({});
    setSelectedAgent('');
    setSelectedTool('');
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
        {/* Summary Row */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-purple-300 uppercase tracking-wider">While you were away</h3>
              <div className="flex items-center gap-3">
                {!summaryLoading && summary.fetchedAt && (
                  <span className="text-xs text-gray-500">{new Date(summary.fetchedAt).toLocaleTimeString()}</span>
                )}
                <button
                  onClick={handleNarrateSummary}
                  disabled={summaryLoading || summaryNarrating}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600/80 text-white hover:bg-blue-600 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {summaryNarrating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Volume2 className="w-4 h-4" />}
                  {summaryNarrating ? 'Speaking...' : 'Play summary'}
                </button>
              </div>
            </div>
            <p className="mt-3 text-sm text-gray-200 leading-6">
              {summaryLoading ? 'Generating summary...' : activitySummaryText}
            </p>
            {!summaryLoading && (
              <div className="mt-4 text-xs text-gray-500">
                <span>{summary.unreadCount} unread {summary.unreadCount === 1 ? 'intent' : 'intents'} across {summary.unreadAgents} {summary.unreadAgents === 1 ? 'agent' : 'agents'}.</span>
              </div>
            )}
            {!summaryLoading && selectedAgent && (
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  onClick={() => handleAgentWideReadChange(true)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-purple-600/80 text-white hover:bg-purple-600 transition-colors"
                >
                  Mark {selectedAgentDisplayName || 'agent'} read
                </button>
                <button
                  onClick={() => handleAgentWideReadChange(false)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-800 text-gray-300 hover:bg-gray-700 transition-colors"
                >
                  Mark {selectedAgentDisplayName || 'agent'} unread
                </button>
              </div>
            )}
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-blue-300 uppercase tracking-wider">Needs your approval</h3>
              {!summaryLoading && (
                <span className="text-xs text-gray-500">{summary.pendingCount} pending</span>
              )}
            </div>
            <p className="mt-3 text-sm text-gray-200 leading-6">
              {summaryLoading ? 'Checking pending actions...' : approvalSummaryText}
            </p>
            {!summaryLoading && (
              <div className="mt-4 text-xs text-gray-500">
                <span>{summary.pendingAgents} {summary.pendingAgents === 1 ? 'agent' : 'agents'} affected.</span>
              </div>
            )}
          </div>
        </div>

        {/* Agents Row */}
        <AgentList
          agents={agents}
          selectedAgent={selectedAgent}
          onSelect={handleAgentSelect}
        />

        {/* Two Column Layout */}
        <div className="grid grid-cols-12 gap-6">
          <div className="col-span-12 lg:col-span-3">
            <ToolList
              tools={currentTools}
              selectedTool={selectedTool}
              onSelect={handleToolSelect}
            />
          </div>

          <div className="col-span-12 lg:col-span-5 xl:col-span-6">
            <IntentHistory
              intents={currentIntents}
              selectedTool={selectedTool}
              toolName={currentToolName}
              onApprove={handleApprove}
              onDeny={handleDeny}
              onBulkReadChange={handleMarkAllRead}
              onToggleRead={handleToggleIntentRead}
              onNarrateIntent={handleNarrateIntent}
              narratingIntentId={narratingIntentId}
            />
          </div>

          <div className="col-span-12 lg:col-span-4 xl:col-span-3">
            <DashboardAssistantChat
              messages={assistantMessages}
              quickActions={quickActions}
              onSendMessage={handleSendAssistantMessage}
              onQuickAction={handleAssistantQuickAction}
              onResetConversation={resetAssistantConversation}
              isStreaming={assistantStreaming}
              conversationId={conversationId}
              mode={assistantMode}
              onModeChange={setAssistantMode}
              summary={{
                activity: activitySummaryText,
                approval: approvalSummaryText,
                loading: summaryLoading,
                narrating: summaryNarrating,
                onNarrate: handleNarrateSummary,
                fetchedAt: summary.fetchedAt,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default ApprovalDashboard;
