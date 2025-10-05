import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Loader2, MessageCircle, Play, RotateCcw, Send, Square, Volume2 } from 'lucide-react';

import type {
  AssistantQuickAction,
  ChatMessage,
  SendMessageOptions,
} from '../../hooks/useDashboardAssistantChat';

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
          <p className="font-medium text-gray-200">Welcome back, Conduit admin.</p>
          <p className="mt-2 text-sm text-gray-100">Would you like to hear about what your AI agents were doing while you were gone?</p>
          <p className="mt-2 text-xs text-gray-400">Say “Conduit” when you speak so I know you're talking to me.</p>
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
            <span className="inline-flex items-center h-6 rounded-full bg-purple-500/20 text-purple-200 text-[10px] uppercase tracking-wide px-3">Beta</span>
          </div>
          <p className="mt-1 text-xs text-gray-500">Talk to Conduit using text or by saying “Conduit” while speaking.</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleStopButtonClick}
            onDoubleClick={handleStopButtonDoubleClick}
            className="inline-flex items-center gap-1 rounded-lg border border-gray-700 px-2 py-1 text-xs text-gray-400 hover:text-white hover:border-gray-500 transition"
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
            className="inline-flex items-center gap-1 rounded-lg border border-gray-700 px-2 py-1 text-xs text-gray-400 hover:text-white hover:border-gray-500 transition"
          >
            <RotateCcw className="w-3 h-3" />
            Reset
          </button>
        </div>
      </div>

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
        {quickActions.filter(Boolean).length > 0 && (
          <div className="flex flex-wrap gap-2">
            {quickActions
              .filter((action): action is AssistantQuickAction => Boolean(action))
              .map((action) => (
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
            placeholder="Ask Conduit for updates, policies, or specific intents"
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

      {conversationId ? (
        <div className="border-t border-gray-900 px-4 py-2 text-[10px] text-gray-500">
          Conversation ID: <code className="text-gray-400">{conversationId}</code>
        </div>
      ) : null}
    </div>
  );
};

export default DashboardAssistantChat;
