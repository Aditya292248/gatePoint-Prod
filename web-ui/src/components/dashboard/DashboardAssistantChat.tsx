import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Loader2, MessageCircle, Play, RotateCcw, Send, Square, Volume2 } from 'lucide-react';

import type { AssistantQuickAction, ChatMessage, SendMessageOptions } from '../../hooks/useDashboardAssistantChat';

type DashboardAssistantChatProps = {
  messages: ChatMessage[];
  quickActions: AssistantQuickAction[];
  onSendMessage: (message: string, options?: SendMessageOptions) => Promise<void>;
  onQuickAction: (action: AssistantQuickAction) => Promise<void>;
  onResetConversation: () => void;
  onStopAudio: () => void;
  onStartListening: () => void;
  onStopListening: () => void;
  isListening: boolean;
  isStreaming: boolean;
  conversationId?: string;
};

const messageContainerClasses = (role: ChatMessage['role']) => {
  switch (role) {
    case 'user':
      return 'self-end bg-gray-600/20 border border-gray-500/40 text-gray-100';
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
  onStopAudio,
  onStartListening,
  onStopListening,
  isListening,
  isStreaming,
  conversationId,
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
      } catch (error) {
        console.error('Quick action failed', error);
      }
    },
    [onQuickAction],
  );

  const handleReset = useCallback(() => {
    onResetConversation();
  }, [onResetConversation]);

  const handleStopButtonClick = useCallback(() => {
    onStopAudio();

    if (!isListening) {
      onStartListening();
    }
  }, [isListening, onStartListening, onStopAudio]);

  const handleStopButtonDoubleClick = useCallback(() => {
    onStopAudio();

    if (isListening) {
      onStopListening();
    } else {
      onStartListening();
    }
  }, [isListening, onStartListening, onStopListening, onStopAudio]);

  const renderMessages = () => {
    if (sortedMessages.length === 0) {
      return (
        <div className="bg-gray-800/60 border border-dashed border-gray-700 rounded-lg p-4 text-sm text-gray-300">
          <p className="font-medium text-gray-200">Welcome back, Gatepoint admin.</p>
          <p className="mt-2 text-sm text-gray-100">
            Would you like to hear about what your AI agents were doing while you were gone?
          </p>
          <p className="mt-2 text-xs text-gray-400">Say “Gatepoint” when you speak so I know you're talking to me.</p>
        </div>
      );
    }

    return sortedMessages.map((message) => (
      <div
        key={message.id}
        className={`max-w-[85%] px-4 py-3 rounded-2xl shadow-sm border ${messageContainerClasses(message.role)}`}
      >
        <div className="flex items-center gap-2 text-[10px] uppercase tracking-wide">
          <span className="font-semibold text-gray-400">
            {message.role === 'assistant' ? 'Gatepoint' : message.role === 'user' ? 'You' : 'System'}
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
    <div className="flex h-full min-h-[28rem] flex-col overflow-hidden rounded-2xl border border-gray-800/80 bg-gray-900/80 shadow-[0_24px_44px_-18px_rgba(0,0,0,0.65)]">
      <div className="flex flex-col gap-4 border-b border-gray-800/80 bg-gray-950/60 px-5 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="min-w-0 sm:flex-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Bot className="w-4 h-4 text-gray-400" />
            <span>Gatepoint Assistant</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          <button
            type="button"
            onClick={handleStopButtonClick}
            onDoubleClick={handleStopButtonDoubleClick}
            className="inline-flex items-center gap-1 rounded-lg border border-gray-700 px-3 py-2 text-xs text-gray-300 transition hover:border-gray-500 hover:text-white"
          >
            {isListening ? (
              <>
                <Square className="w-3 h-3" />
                Stop
              </>
            ) : (
              <>
                <Play className="w-3 h-3" />
                Start
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1 rounded-lg border border-gray-700 px-3 py-2 text-xs text-gray-300 transition hover:border-gray-500 hover:text-white"
          >
            <RotateCcw className="w-3 h-3" />
            Reset
          </button>
        </div>
      </div>

      <div ref={listRef} className="flex flex-1 flex-col gap-3 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5">
        {renderMessages()}
        {isStreaming && (
          <div className="flex items-center gap-2 text-xs text-gray-300">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Gatepoint is thinking…</span>
          </div>
        )}
      </div>
      <div className="border-t border-gray-800/80 bg-gray-950/40 px-5 py-4 sm:px-6 sm:py-5">
        {quickActions.filter(Boolean).length > 0 && (
          <div className="mb-3 flex flex-wrap gap-2">
            {quickActions
              .filter((action): action is AssistantQuickAction => Boolean(action))
              .map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className="flex items-center gap-2 rounded-full border border-gray-700 px-3 py-1.5 text-xs text-gray-300 transition hover:border-gray-500 hover:text-white"
                  onClick={() => handleQuickAction(action)}
                  disabled={isStreaming}
                >
                  <MessageCircle className="w-3 h-3" />
                  {action.label}
                </button>
              ))}
          </div>
        )}
        <form onSubmit={handleSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <textarea
            className="min-h-[72px] flex-1 resize-none rounded-xl border border-gray-800 bg-gray-900/60 px-3 py-2 text-sm text-gray-100 placeholder:text-gray-500 transition focus:border-gray-500 focus:outline-none focus:ring-1 focus:ring-gray-500 sm:min-h-[52px]"
            rows={3}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Ask Gatepoint for updates, policies, or specific intents"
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
            className="inline-flex h-[44px] w-full items-center justify-center rounded-xl bg-gray-600 text-sm font-semibold text-white transition hover:bg-gray-500 disabled:opacity-50 sm:h-[48px] sm:w-[48px]"
            disabled={isStreaming || draft.trim().length === 0}
          >
            {isStreaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          </button>
        </form>
      </div>

      {conversationId ? (
        <div className="border-t border-gray-800/80 bg-gray-950/60 px-5 py-2 text-[10px] text-gray-500">
          Conversation ID: <code className="text-gray-400">{conversationId}</code>
        </div>
      ) : null}
    </div>
  );
};

export default DashboardAssistantChat;
