import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Loader2, MessageCircle, RotateCcw, Send, Volume2 } from 'lucide-react';

import type {
  AssistantQuickAction,
  ChatMessage,
  SendMessageOptions,
} from '../../hooks/useDashboardAssistantChat';

type AssistantMode = 'chat' | 'legacy';

type SummaryInfo = {
  activity: string;
  approval: string;
  loading: boolean;
  narrating: boolean;
  onNarrate: () => Promise<void> | void;
  fetchedAt?: string;
};

type DashboardAssistantChatProps = {
  messages: ChatMessage[];
  quickActions: AssistantQuickAction[];
  onSendMessage: (message: string, options?: SendMessageOptions) => Promise<void>;
  onQuickAction: (action: AssistantQuickAction) => Promise<void>;
  onResetConversation: () => void;
  isStreaming: boolean;
  conversationId?: string;
  mode: AssistantMode;
  onModeChange: (mode: AssistantMode) => void;
  summary: SummaryInfo;
};

const modeButtonClasses = (active: boolean) =>
  `px-3 py-1 text-xs font-medium rounded-lg transition-colors ${
    active ? 'bg-purple-600 text-white' : 'bg-transparent text-gray-400 hover:text-gray-200'
  }`;

const messageContainerClasses = (role: ChatMessage['role']) => {
  switch (role) {
    case 'user':
      return 'self-end bg-purple-600/20 border border-purple-500/40 text-purple-100';
    case 'assistant':
      return 'self-start bg-gray-800/80 border border-gray-700 text-gray-100';
    default:
      return 'self-center bg-gray-800/50 border border-dashed border-gray-700 text-gray-300';
  }
};

const formatTimestamp = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

const DashboardAssistantChat: React.FC<DashboardAssistantChatProps> = ({
  messages,
  quickActions,
  onSendMessage,
  onQuickAction,
  onResetConversation,
  isStreaming,
  conversationId,
  mode,
  onModeChange,
  summary,
}) => {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  const sortedMessages = useMemo(() => {
    return [...messages].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [messages]);

  useEffect(() => {
    const node = listRef.current;
    if (!node) {
      return;
    }

    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
  }, [sortedMessages.length]);

  const handleSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmed = draft.trim();
      if (!trimmed) {
        return;
      }

      try {
        await onSendMessage(trimmed, { source: 'text' });
        setDraft('');
      } catch (error) {
        console.error('Failed to send assistant message', error);
      }
    },
    [draft, onSendMessage],
  );

  const handleQuickAction = useCallback(
    async (action: AssistantQuickAction) => {
      try {
        await onQuickAction(action);
        if (action.kind === 'chat') {
          onModeChange('chat');
        } else if (action.kind === 'narrate_summary') {
          onModeChange('legacy');
        }
      } catch (error) {
        console.error('Quick action failed', error);
      }
    },
    [onModeChange, onQuickAction],
  );

  const handleReset = useCallback(() => {
    onResetConversation();
    onModeChange('chat');
  }, [onModeChange, onResetConversation]);

  const renderMessages = () => {
    if (sortedMessages.length === 0) {
      return (
        <div className="bg-gray-800/60 border border-dashed border-gray-700 rounded-lg p-4 text-sm text-gray-300">
          <p className="font-medium text-gray-200">Ask Conduit about your agents</p>
          <p className="mt-1 text-xs text-gray-400">
            Try saying, "Conduit, what happened while I was away?" or ask about a policy.
          </p>
        </div>
      );
    }

    return sortedMessages.map((message) => (
      <div key={message.id} className={`max-w-[85%] px-4 py-3 rounded-2xl shadow-sm border ${messageContainerClasses(message.role)}`}>
        <div className="flex items-center gap-2 text-[10px] uppercase tracking-wide">
          <span className="font-semibold text-gray-400">
            {message.role === 'assistant' ? 'Conduit' : message.role === 'user' ? 'You' : 'System'}
          </span>
          {message.createdAt && <span className="text-gray-500">{formatTimestamp(message.createdAt)}</span>}
        </div>
        <div className="mt-1 text-sm whitespace-pre-wrap leading-relaxed">{message.content}</div>
        {message.metadata?.hasAudio ? (
          <div className="mt-2 text-[10px] text-gray-500 flex items-center gap-1">
            <Volume2 className="w-3 h-3" />
            <span>Voice playback available</span>
          </div>
        ) : null}
      </div>
    ));
  };

  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl flex flex-col h-full min-h-[28rem]">
      <div className="flex items-start justify-between border-b border-gray-800 p-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Bot className="w-4 h-4 text-purple-400" />
            <span>Conduit Assistant</span>
            <span className="text-[10px] uppercase tracking-wide bg-purple-500/20 text-purple-200 px-2 py-0.5 rounded-full">Beta</span>
          </div>
          <p className="mt-1 text-xs text-gray-500">Chat with Conduit or fall back to the legacy summary experience.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 bg-gray-800/70 rounded-lg p-1">
            <button
              type="button"
              className={modeButtonClasses(mode === 'chat')}
              onClick={() => onModeChange('chat')}
            >
              Chat
            </button>
            <button
              type="button"
              className={modeButtonClasses(mode === 'legacy')}
              onClick={() => onModeChange('legacy')}
            >
              Legacy summary
            </button>
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1 rounded-lg border border-gray-700 px-2 py-1 text-xs text-gray-400 hover:text-white hover:border-gray-500 transition"
          >
            <RotateCcw className="w-3 h-3" />
            Reset
          </button>
        </div>
      </div>

      {mode === 'chat' ? (
        <>
          <div ref={listRef} className="flex-1 overflow-y-auto p-4 space-y-3 flex flex-col">
            {renderMessages()}
            {isStreaming && (
              <div className="flex items-center gap-2 text-xs text-blue-300">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Conduit is thinking…</span>
              </div>
            )}
          </div>
          <div className="border-t border-gray-800 p-4 space-y-3">
            {quickActions.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {quickActions.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    className="flex items-center gap-2 px-3 py-1.5 rounded-full border border-gray-700 text-xs text-gray-300 hover:text-white hover:border-gray-500 transition"
                    onClick={() => handleQuickAction(action)}
                    disabled={isStreaming}
                  >
                    <MessageCircle className="w-3 h-3" />
                    {action.label}
                  </button>
                ))}
              </div>
            )}
            <form onSubmit={handleSubmit} className="flex gap-2 items-end">
              <textarea
                className="flex-1 resize-none rounded-lg border border-gray-800 bg-gray-800/60 px-3 py-2 text-sm text-gray-100 placeholder:text-gray-500 focus:border-purple-500 focus:outline-none focus:ring-1 focus:ring-purple-500"
                rows={2}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder="Ask Conduit for a summary, policy guidance, or specific intent details"
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    const trimmed = draft.trim();
                    if (!trimmed) {
                      return;
                    }

                    void onSendMessage(trimmed, { source: 'text' })
                      .then(() => {
                        setDraft('');
                      })
                      .catch((error) => {
                        console.error('Failed to send assistant message', error);
                      });
                  }
                }}
              />
              <button
                type="submit"
                className="inline-flex h-[42px] w-[42px] items-center justify-center rounded-lg bg-purple-600 text-white hover:bg-purple-500 transition disabled:opacity-50"
                disabled={isStreaming || draft.trim().length === 0}
              >
                {isStreaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </form>
          </div>
        </>
      ) : (
        <div className="flex-1 flex flex-col">
          <div className="flex-1 overflow-y-auto p-4 space-y-3 text-sm text-gray-200">
            <div className="bg-gray-800/40 border border-gray-800 rounded-lg p-3">
              <p className="text-xs uppercase text-gray-400">Activity summary</p>
              <p className="mt-1 whitespace-pre-wrap text-gray-100">
                {summary.loading ? 'Generating summary…' : summary.activity || 'No recent activity.'}
              </p>
            </div>
            <div className="bg-gray-800/40 border border-gray-800 rounded-lg p-3">
              <p className="text-xs uppercase text-gray-400">Approvals summary</p>
              <p className="mt-1 whitespace-pre-wrap text-gray-100">
                {summary.loading ? 'Checking approvals…' : summary.approval || 'No approvals pending.'}
              </p>
            </div>
            {summary.fetchedAt && (
              <p className="text-xs text-gray-500">
                Updated {new Date(summary.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
              </p>
            )}
          </div>
          <div className="border-t border-gray-800 p-4 space-y-2">
            <button
              type="button"
              onClick={() => summary.onNarrate()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-purple-600/90 px-4 py-2 text-sm font-semibold text-white hover:bg-purple-600 transition disabled:opacity-60"
              disabled={summary.loading || summary.narrating}
            >
              {summary.narrating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Volume2 className="w-4 h-4" />}
              {summary.narrating ? 'Speaking…' : 'Play summary'}
            </button>
            <p className="text-[11px] text-gray-500">Switch back to chat whenever you want a conversational follow-up.</p>
          </div>
        </div>
      )}

      {conversationId && mode === 'chat' ? (
        <div className="border-t border-gray-900 px-4 py-2 text-[10px] text-gray-500">
          Conversation ID: <code className="text-gray-400">{conversationId}</code>
        </div>
      ) : null}
    </div>
  );
};

export default DashboardAssistantChat;
