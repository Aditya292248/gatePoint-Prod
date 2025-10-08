import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Mail, Database, Search, Code, FileText } from 'lucide-react';
import DashboardLayout from '../components/layout/DashboardLayout';
import AgentList from '../components/dashboard/AgentList';
import ToolList from '../components/dashboard/ToolList';
import IntentHistory from '../components/dashboard/IntentHistory';
import AdminTokenSetup from '../components/dashboard/AdminTokenSetup';
import AgentIntegrationCard from '../components/dashboard/AgentIntegrationCard';
import {
  dashboardApi,
  type DashboardAgent,
  type IssuePersonalAccessTokenResponse,
  type PersonalAccessTokenMetadata,
} from '../services/dashboardApi';
import { authApi } from '../services/authApi';
import { getAdminTokenCookie, refreshAdminTokenCookie, clearAdminTokenCookie } from '../utils/adminToken';
import useVoiceDashboardAssistant from '../hooks/useVoiceDashboardAssistant';
import DashboardAssistantChat from '../components/dashboard/DashboardAssistantChat';
import useDashboardAssistantChat, {
  AssistantQuickAction,
  ChatMessage,
  SendMessageOptions,
} from '../hooks/useDashboardAssistantChat';

const isBrowser = typeof window !== 'undefined';

const getStoredPortalValue = (key: string) => {
  if (!isBrowser) {
    return '';
  }

  return window.localStorage.getItem(key) ?? '';
};

type TenantContext = {
  id: string;
  name: string;
};

type DashboardSummaryState = {
  activitySummary: string;
  approvalSummary: string;
  unreadCount: number;
  pendingCount: number;
  unreadAgents: number;
  pendingAgents: number;
  fetchedAt: string;
  tenantId: string;
  tenantName: string;
};

type TenantMetadataState = {
  id: string;
  name: string;
  hasApiKey: boolean;
  apiKeyActive: boolean;
  apiKeyCreatedAt: string;
  apiKeyExpiresAt: string;
  apiKeyRevokedAt: string;
};

const ApprovalDashboard = () => {
  const initialAdminToken = typeof document !== 'undefined' ? getAdminTokenCookie() : '';

  const [adminToken, setAdminToken] = useState(initialAdminToken);
  const [selectedAgent, setSelectedAgent] = useState('');
  const [selectedTool, setSelectedTool] = useState('');
  const [agents, setAgents] = useState<DashboardAgent[]>([]);
  const [toolCalls, setToolCalls] = useState({});
  const [loading, setLoading] = useState(() => initialAdminToken.length > 0);
  const [error, setError] = useState('');
  const [isCreatingAgent, setIsCreatingAgent] = useState(false);
  const [tenantContext, setTenantContext] = useState<TenantContext>(() => ({
    id: getStoredPortalValue('conduit.portalTenantId'),
    name: getStoredPortalValue('conduit.portalTenantName'),
  }));
  const [summary, setSummary] = useState<DashboardSummaryState>(() => ({
    activitySummary: '',
    approvalSummary: '',
    unreadCount: 0,
    pendingCount: 0,
    unreadAgents: 0,
    pendingAgents: 0,
    fetchedAt: '',
    tenantId: getStoredPortalValue('conduit.portalTenantId'),
    tenantName: getStoredPortalValue('conduit.portalTenantName'),
  }));
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [narratingIntentId, setNarratingIntentId] = useState('');
  const [tenantMetadata, setTenantMetadata] = useState<TenantMetadataState>(() => ({
    id: getStoredPortalValue('conduit.portalTenantId'),
    name: getStoredPortalValue('conduit.portalTenantName'),
    hasApiKey: false,
    apiKeyActive: false,
    apiKeyCreatedAt: '',
    apiKeyExpiresAt: '',
    apiKeyRevokedAt: '',
  }));
  const [issuedTenantApiKey, setIssuedTenantApiKey] = useState('');
  const [issuingTenantApiKey, setIssuingTenantApiKey] = useState(false);
  const [tenantApiKeyError, setTenantApiKeyError] = useState('');
  const [revokingTenantApiKey, setRevokingTenantApiKey] = useState(false);
  const [revokeTenantApiKeyError, setRevokeTenantApiKeyError] = useState('');
  const [personalAccessTokens, setPersonalAccessTokens] = useState<PersonalAccessTokenMetadata[]>([]);
  const [issuingPersonalAccessToken, setIssuingPersonalAccessToken] = useState(false);
  const [issuedPersonalAccessToken, setIssuedPersonalAccessToken] =
    useState<IssuePersonalAccessTokenResponse | null>(null);
  const [personalAccessTokenError, setPersonalAccessTokenError] = useState('');
  const [revokingPersonalAccessTokenId, setRevokingPersonalAccessTokenId] = useState('');
  const [revokePersonalAccessTokenError, setRevokePersonalAccessTokenError] = useState('');
  const hasAdminToken = adminToken.length > 0;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playbackResolverRef = useRef<(() => void) | null>(null);
  const playbackRejectRef = useRef<((reason?: unknown) => void) | null>(null);
  const lastVoiceTranscriptRef = useRef('');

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
      const tenantId = response.tenantId ?? '';
      const tenantName = response.tenantName ?? '';

      setSummary({
        activitySummary: response.activitySummary,
        approvalSummary: response.approvalSummary,
        unreadCount: response.unreadCount,
        pendingCount: response.pendingCount,
        unreadAgents: response.unreadAgents,
        pendingAgents: response.pendingAgents,
        fetchedAt: new Date().toISOString(),
        tenantId,
        tenantName,
      });

      if (isBrowser) {
        if (tenantId) {
          window.localStorage.setItem('conduit.portalTenantId', tenantId);
        } else {
          window.localStorage.removeItem('conduit.portalTenantId');
        }

        if (tenantName) {
          window.localStorage.setItem('conduit.portalTenantName', tenantName);
        } else {
          window.localStorage.removeItem('conduit.portalTenantName');
        }
      }

      setTenantContext({ id: tenantId, name: tenantName });
    } catch (err) {
      console.error('Error fetching dashboard summary:', err);
    } finally {
      setSummaryLoading(false);
    }
  }, []);

  const fetchPersonalAccessTokens = useCallback(async () => {
    if (!adminToken) {
      return;
    }

    try {
      const response = await dashboardApi.listPersonalAccessTokens();
      setPersonalAccessTokens(response.tokens);
    } catch (err) {
      console.error('Error fetching personal access tokens:', err);
    }
  }, [adminToken]);

  const refreshTenantMetadata = useCallback(async () => {
    if (!adminToken) {
      return;
    }

    try {
      const response = await dashboardApi.getTenantMetadata();

      setTenantMetadata({
        id: response.tenant.id,
        name: response.tenant.name,
        hasApiKey: response.tenant.has_api_key,
        apiKeyActive: response.tenant.api_key_active,
        apiKeyCreatedAt: response.tenant.api_key_created_at ?? '',
        apiKeyExpiresAt: response.tenant.api_key_expires_at ?? '',
        apiKeyRevokedAt: response.tenant.api_key_revoked_at ?? '',
      });

      setTenantContext({
        id: response.tenant.id,
        name: response.tenant.name,
      });

      setSummary((prev) => ({
        ...prev,
        tenantId: response.tenant.id,
        tenantName: response.tenant.name,
      }));
    } catch (err) {
      console.error('Error refreshing tenant metadata:', err);
    }
  }, [adminToken, setSummary]);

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

  // Fetch agents once an admin session token is available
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

        if (
          err instanceof Error &&
          (err.message.toLowerCase().includes('not signed in') || err.message.toLowerCase().includes('expired'))
        ) {
          setAdminToken('');
          setError('');
        } else {
          setError('Failed to load agents. Please sign in again.');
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
      fetchPersonalAccessTokens();
    }
  }, [adminToken, fetchSummary, fetchPersonalAccessTokens]);

  useEffect(() => {
    if (!adminToken) {
      setAgents([]);
      setToolCalls({});
      setSelectedAgent('');
      setSelectedTool('');
      setError('');
      setLoading(false);
      setTenantMetadata({
        id: '',
        name: '',
        hasApiKey: false,
        apiKeyActive: false,
        apiKeyCreatedAt: '',
        apiKeyExpiresAt: '',
        apiKeyRevokedAt: '',
      });
      setIssuedTenantApiKey('');
      setTenantApiKeyError('');
      setRevokeTenantApiKeyError('');
      setRevokingTenantApiKey(false);
      setPersonalAccessTokens([]);
      setIssuedPersonalAccessToken(null);
      setPersonalAccessTokenError('');
      setRevokePersonalAccessTokenError('');
      setRevokingPersonalAccessTokenId('');
    }
  }, [adminToken]);

  useEffect(() => {
    if (!adminToken) {
      return;
    }

    let isActive = true;

    const fetchTenantDetails = async () => {
      try {
        await refreshTenantMetadata();
      } catch (err) {
        if (!isActive) {
          return;
        }

        console.error('Error fetching tenant metadata:', err);
      }
    };

    fetchTenantDetails();

    return () => {
      isActive = false;
    };
  }, [adminToken, refreshTenantMetadata]);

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

  const handleCreateAgent = async () => {
    if (isCreatingAgent) {
      return;
    }

    const agentNameInput = typeof window !== 'undefined'
      ? window.prompt('Give your agent a friendly name (optional)')
      : '';

    if (agentNameInput === null) {
      return;
    }

    const trimmedName = agentNameInput?.trim();

    setIsCreatingAgent(true);
    setError('');

    try {
      const response = await dashboardApi.createAgent(
        trimmedName && trimmedName.length > 0 ? { name: trimmedName } : {},
      );

      setAgents((prev) => [response.agent, ...prev]);
      setSelectedAgent(response.agent.id);
      setSelectedTool('');
      setToolCalls({});

      await fetchSummary();
    } catch (err) {
      console.error('Error creating agent:', err);
      if (err instanceof Error) {
        setError(err.message || 'Failed to create agent.');
      } else {
        setError('Failed to create agent.');
      }
    } finally {
      setIsCreatingAgent(false);
    }
  };

  const handleRevokeTenantApiKey = useCallback(async () => {
    if (!adminToken) {
      setRevokeTenantApiKeyError('You must be signed in to revoke the tenant API key.');
      return;
    }

    try {
      setRevokeTenantApiKeyError('');
      setRevokingTenantApiKey(true);
      await dashboardApi.revokeTenantApiKey();
      await refreshTenantMetadata();
      setIssuedTenantApiKey('');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setRevokeTenantApiKeyError(message);
    } finally {
      setRevokingTenantApiKey(false);
    }
  }, [adminToken, refreshTenantMetadata]);

  const handleRevokePersonalAccessToken = useCallback(
    async (tokenId: string) => {
      if (!adminToken) {
        setRevokePersonalAccessTokenError('You must be signed in to revoke a personal access token.');
        return;
      }

      try {
        setRevokePersonalAccessTokenError('');
        setRevokingPersonalAccessTokenId(tokenId);
        await dashboardApi.revokePersonalAccessToken(tokenId);
        await fetchPersonalAccessTokens();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setRevokePersonalAccessTokenError(message);
      } finally {
        setRevokingPersonalAccessTokenId('');
      }
    },
    [adminToken, fetchPersonalAccessTokens],
  );

  const handleLogout = useCallback(async () => {
    try {
      if (adminToken) {
        await authApi.logout(adminToken);
      }
    } catch (err) {
      console.error('Error logging out:', err);
    } finally {
      clearAdminTokenCookie();
      setAdminToken('');
      setAgents([]);
      setToolCalls({});
      setSelectedAgent('');
      setSelectedTool('');
      setError('');
      setLoading(false);
      setSummary((prev) => ({
        ...prev,
        activitySummary: '',
        approvalSummary: '',
        unreadCount: 0,
        pendingCount: 0,
        unreadAgents: 0,
        pendingAgents: 0,
        fetchedAt: '',
        tenantId: '',
        tenantName: '',
      }));
      setTenantMetadata({
        id: '',
        name: '',
        hasApiKey: false,
        apiKeyActive: false,
        apiKeyCreatedAt: '',
        apiKeyExpiresAt: '',
        apiKeyRevokedAt: '',
      });
      setTenantContext({ id: '', name: '' });
      setIssuedTenantApiKey('');
      setTenantApiKeyError('');
      setRevokeTenantApiKeyError('');
      setRevokingTenantApiKey(false);
      setPersonalAccessTokens([]);
      setIssuedPersonalAccessToken(null);
      setPersonalAccessTokenError('');
      setRevokePersonalAccessTokenError('');
      setRevokingPersonalAccessTokenId('');
      setSummaryLoading(false);
      stopAudioPlayback();
      if (isBrowser) {
        window.localStorage.removeItem('conduit.portalTenantId');
        window.localStorage.removeItem('conduit.portalTenantName');
      }
    }
  }, [adminToken, stopAudioPlayback]);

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
    onNarrateIntent: handleNarrateIntent,
  });

  const handleSendAssistantMessage = useCallback(
    async (message: string, options?: SendMessageOptions) => {
      await sendAssistantMessage(message, options);
    },
    [sendAssistantMessage],
  );

  const handleAssistantQuickAction = useCallback(
    async (action: AssistantQuickAction) => {
      await triggerQuickAction(action);
    },
    [triggerQuickAction],
  );

  const welcomeAssistantMessage = useMemo<ChatMessage>(() => ({
    id: 'conduit-welcome-message',
    role: 'assistant',
    content:
      'Welcome back Conduit admin. Would you like to hear about what your AI agents were doing while you were gone? Say "Conduit" when you want me to listen.',
    createdAt: new Date(0).toISOString(),
  }), []);

  const assistantMessagesWithWelcome = useMemo(() => {
    if (assistantMessages.length === 0) {
      return [welcomeAssistantMessage];
    }

    const hasWelcome = assistantMessages.some((message) => message.id === welcomeAssistantMessage.id);
    return hasWelcome ? assistantMessages : [welcomeAssistantMessage, ...assistantMessages];
  }, [assistantMessages, welcomeAssistantMessage]);

  const truncateLabel = useCallback((value: string, max = 36) => {
    if (!value) {
      return 'intent';
    }
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  }, []);

  const formatToolLabel = useCallback((toolId: string) => {
    if (!toolId) {
      return '';
    }

    return toolId
      .split(/[-_]/)
      .filter(Boolean)
      .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
      .join(' ');
  }, []);

  const stopNarration = useCallback(() => {
    stopAudioPlayback();
    setNarratingIntentId('');
  }, [stopAudioPlayback]);

  useEffect(() => {
    return () => {
      stopNarration();
    };
  }, [stopNarration]);

  const {
    isListening: voiceAssistantListening,
    startListening: startVoiceAssistantListening,
    stopListening: stopVoiceAssistantListening,
  } = useVoiceDashboardAssistant({
    enabled: hasAdminToken && !loading,
    onTranscript: (transcript: string) => {
      const normalized = transcript.trim();
      if (!normalized) {
        return;
      }

      if (!/\bconduit\b/i.test(normalized)) {
        return;
      }

      if (normalized === lastVoiceTranscriptRef.current) {
        return;
      }

      lastVoiceTranscriptRef.current = normalized;

      void handleSendAssistantMessage(normalized, { source: 'voice' })
        .catch((error) => {
          console.error('Failed to send voice assistant message', error);
        })
        .finally(() => {
          lastVoiceTranscriptRef.current = '';
        });
    },
  });

  // Format tools for ToolList component
  const currentTools = Object.entries(toolCalls).map(([toolId, data]) => ({
    id: toolId,
    name: formatToolLabel(toolId),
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
  const resolvedTenantId = tenantMetadata.id || summary.tenantId || tenantContext.id;
  const resolvedTenantName = tenantMetadata.name || summary.tenantName || tenantContext.name;

  const handleGenerateTenantApiKey = async () => {
    if (issuingTenantApiKey) {
      return;
    }

    setIssuingTenantApiKey(true);
    setTenantApiKeyError('');
    setRevokeTenantApiKeyError('');

    try {
      const response = await dashboardApi.generateTenantApiKey();
      setIssuedTenantApiKey(response.api_key);
      setTenantMetadata((prev) => ({
        ...prev,
        hasApiKey: true,
        apiKeyActive: true,
        apiKeyCreatedAt: response.created_at,
        apiKeyExpiresAt: response.expires_at ?? '',
        apiKeyRevokedAt: '',
      }));
    } catch (err) {
      console.error('Error generating tenant API key:', err);
      setTenantApiKeyError(
        err instanceof Error ? err.message : 'Failed to generate tenant API key.',
      );
    } finally {
      setIssuingTenantApiKey(false);
    }
  };

  const handleGeneratePersonalAccessToken = async () => {
    if (issuingPersonalAccessToken) {
      return;
    }

    const defaultLabel = tenantContext.name ? `${tenantContext.name} CLI token` : 'CLI setup token';
    const requestedLabel = typeof window !== 'undefined'
      ? window.prompt('Name this personal access token', defaultLabel)
      : defaultLabel;

    if (requestedLabel === null) {
      return;
    }

    const trimmedLabel = requestedLabel.trim();

    if (trimmedLabel.length === 0) {
      setPersonalAccessTokenError('Token name cannot be empty.');
      return;
    }

    setIssuingPersonalAccessToken(true);
    setPersonalAccessTokenError('');
    setIssuedPersonalAccessToken(null);
    setRevokePersonalAccessTokenError('');

    try {
      const response = await dashboardApi.createPersonalAccessToken({ label: trimmedLabel });
      setIssuedPersonalAccessToken(response);
      await fetchPersonalAccessTokens();
    } catch (err) {
      console.error('Error creating personal access token:', err);
      setPersonalAccessTokenError(
        err instanceof Error ? err.message : 'Failed to create personal access token. Please try again.',
      );
    } finally {
      setIssuingPersonalAccessToken(false);
    }
  };

  const handleTokenSet = (token: string) => {
    setAdminToken(token);
    setAgents([]);
    setToolCalls({});
    setSelectedAgent('');
    setSelectedTool('');
    setLoading(true);
    setError('');
    const storedTenantId = getStoredPortalValue('conduit.portalTenantId');
    const storedTenantName = getStoredPortalValue('conduit.portalTenantName');
    setTenantContext({ id: storedTenantId, name: storedTenantName });
    setSummary((prev) => ({
      ...prev,
      tenantId: storedTenantId,
      tenantName: storedTenantName,
    }));
    setTenantMetadata({
      id: storedTenantId,
      name: storedTenantName,
      hasApiKey: false,
      apiKeyActive: false,
      apiKeyCreatedAt: '',
      apiKeyExpiresAt: '',
    });
    setIssuedTenantApiKey('');
    setTenantApiKeyError('');
  };

  // Show auth screen if no session token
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
          <p className="text-gray-400">Please sign in again to continue.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      <DashboardLayout tenantId={summary.tenantId} tenantName={summary.tenantName} onLogout={handleLogout}>
      
      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Summary Row */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-purple-300 uppercase tracking-wider">While you were away</h3>
              {!summaryLoading && summary.fetchedAt && (
                <span className="text-xs text-gray-500">{new Date(summary.fetchedAt).toLocaleTimeString()}</span>
              )}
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
          onCreateAgent={adminToken ? handleCreateAgent : undefined}
          isCreatingAgent={isCreatingAgent}
        />

        <AgentIntegrationCard
          tenantId={resolvedTenantId}
          tenantName={resolvedTenantName}
          agentId={selectedAgent}
          agentName={selectedAgentDetails?.name}
          agentAlias={selectedAgentDetails?.alias || ''}
          agentRegistered={selectedAgentDetails?.hasRegisteredKey ?? false}
          agentRegisteredAt={selectedAgentDetails?.registeredAt}
          hasApiKey={tenantMetadata.apiKeyActive}
          apiKeyCreatedAt={tenantMetadata.apiKeyCreatedAt}
          apiKeyExpiresAt={tenantMetadata.apiKeyExpiresAt}
          issuedApiKey={issuedTenantApiKey}
          generatingApiKey={issuingTenantApiKey}
          apiKeyError={tenantApiKeyError}
          onGenerateApiKey={handleGenerateTenantApiKey}
          onRevokeApiKey={tenantMetadata.apiKeyActive ? handleRevokeTenantApiKey : undefined}
          revokingApiKey={revokingTenantApiKey}
          revokeApiKeyError={revokeTenantApiKeyError}
          personalAccessTokens={personalAccessTokens}
          issuedPersonalAccessToken={issuedPersonalAccessToken}
          issuingPersonalAccessToken={issuingPersonalAccessToken}
          personalAccessTokenError={personalAccessTokenError}
          onGeneratePersonalAccessToken={handleGeneratePersonalAccessToken}
          onRevokePersonalAccessToken={handleRevokePersonalAccessToken}
          revokingPersonalAccessTokenId={revokingPersonalAccessTokenId}
          revokePersonalAccessTokenError={revokePersonalAccessTokenError}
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
              messages={assistantMessagesWithWelcome}
              quickActions={quickActions}
              onSendMessage={handleSendAssistantMessage}
              onQuickAction={handleAssistantQuickAction}
              onResetConversation={resetAssistantConversation}
              onStopAudio={stopAudioPlayback}
              onStartListening={startVoiceAssistantListening}
              onStopListening={stopVoiceAssistantListening}
              isListening={voiceAssistantListening}
              isStreaming={assistantStreaming}
              conversationId={conversationId}
            />
          </div>
        </div>
      </div>
    </DashboardLayout>
    </div>
  );
};

export default ApprovalDashboard;
