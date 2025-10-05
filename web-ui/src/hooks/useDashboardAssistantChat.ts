import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { dashboardApi } from '../services/dashboardApi';

export type ChatMessageRole = 'user' | 'assistant' | 'system';

export type ChatMessage = {
  id: string;
  role: ChatMessageRole;
  content: string;
  createdAt: string;
  metadata?: Record<string, unknown>;
  isStreaming?: boolean;
};

export type AssistantQuickAction = {
  id: string;
  label: string;
  kind: 'chat' | 'narrate_summary' | 'narrate_intent';
  message?: string;
  intent_id?: string;
};

type ChatStreamStateEvent = {
  type: 'state';
  conversation_id: string;
};

type ChatStreamMessageEvent = {
  type: 'message';
  message: {
    id: string;
    role: ChatMessageRole | string;
    content: string;
    created_at: string;
    metadata?: Record<string, unknown>;
  };
};

type ChatStreamSpeechEvent = {
  type: 'speech';
  message_id: string;
  audio_base64: string;
};

type ChatStreamQuickActionsEvent = {
  type: 'quick_actions';
  quick_actions?: AssistantQuickAction[];
};

type ChatStreamErrorEvent = {
  type: 'error';
  error: string;
};

type ChatStreamDoneEvent = {
  type: 'done';
};

type ChatStreamEvent =
  | ChatStreamStateEvent
  | ChatStreamMessageEvent
  | ChatStreamSpeechEvent
  | ChatStreamQuickActionsEvent
  | ChatStreamErrorEvent
  | ChatStreamDoneEvent;

export type SendMessageOptions = {
  source?: 'text' | 'voice' | 'quick_action';
};

type UseDashboardAssistantChatOptions = {
  enabled: boolean;
  playAudioFromBase64: (audio: string) => Promise<void>;
  stopAudioPlayback: () => void;
  onLegacySummary?: () => Promise<void> | void;
  onNarrateIntent?: (intentId: string) => Promise<void> | void;
};

type UseDashboardAssistantChatResult = {
  messages: ChatMessage[];
  quickActions: AssistantQuickAction[];
  isStreaming: boolean;
  conversationId?: string;
  sendMessage: (message: string, options?: SendMessageOptions) => Promise<void>;
  resetConversation: () => void;
  triggerQuickAction: (action: AssistantQuickAction) => Promise<void>;
};

const sortMessages = (messages: ChatMessage[]): ChatMessage[] => {
  return [...messages].sort((a, b) => {
    const left = new Date(a.createdAt).getTime();
    const right = new Date(b.createdAt).getTime();
    return left - right;
  });
};

const normalizeRole = (role: string): ChatMessageRole => {
  if (role === 'assistant' || role === 'user' || role === 'system') {
    return role;
  }
  return role === 'bot' ? 'assistant' : 'user';
};

const toChatMessage = (
  payload: ChatStreamMessageEvent['message'],
  overrides?: Partial<ChatMessage>,
): ChatMessage => {
  return {
    id: payload.id,
    role: normalizeRole(payload.role),
    content: payload.content,
    createdAt: payload.created_at,
    metadata: payload.metadata,
    ...overrides,
  };
};

const SYSTEM_ERROR_MESSAGE = 'Conduit assistant encountered an error. Please try again.';

const useDashboardAssistantChat = ({
  enabled,
  playAudioFromBase64,
  stopAudioPlayback,
  onLegacySummary,
  onNarrateIntent,
}: UseDashboardAssistantChatOptions): UseDashboardAssistantChatResult => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [quickActions, setQuickActions] = useState<AssistantQuickAction[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [isStreaming, setIsStreaming] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  const resetConversation = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setConversationId(undefined);
    setMessages([]);
    setQuickActions([]);
    setIsStreaming(false);
  }, []);

  useEffect(() => {
    if (!enabledRef.current && enabled) {
      // The hook has just been enabled; nothing special to do yet.
      return;
    }

    if (!enabled) {
      resetConversation();
    }
  }, [enabled, resetConversation]);

  const sendMessage = useCallback(
    async (rawMessage: string, options?: SendMessageOptions) => {
      if (!enabledRef.current) {
        return;
      }

      const trimmed = rawMessage.trim();
      if (!trimmed) {
        return;
      }

      abortControllerRef.current?.abort();

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const localId = `local-${Date.now()}`;
      const createdAt = new Date().toISOString();

      setMessages((prev) =>
        sortMessages([
          ...prev,
          {
            id: localId,
            role: 'user',
            content: trimmed,
            createdAt,
            metadata: {
              source: options?.source ?? 'text',
              localEchoId: localId,
            },
            isStreaming: false,
          },
        ]),
      );

      setIsStreaming(true);

      try {
        const response = await dashboardApi.chatStream(
          {
            conversation_id: conversationId,
            message: trimmed,
            metadata: {
              source: options?.source ?? 'text',
            },
          },
          { signal: controller.signal },
        );

        if (!response.body) {
          throw new Error('Streaming response body is not supported in this environment.');
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const processEvent = (event: ChatStreamEvent) => {
          switch (event.type) {
            case 'state': {
              setConversationId(event.conversation_id);
              break;
            }
            case 'message': {
              const incoming = toChatMessage(event.message);

              setMessages((prev) => {
                const next = [...prev];

                if (incoming.role === 'user') {
                  const placeholderIndex = next.findIndex(
                    (entry) => entry.role === 'user' && Boolean(entry.metadata?.localEchoId),
                  );

                  if (placeholderIndex >= 0) {
                    next[placeholderIndex] = { ...incoming };
                  } else {
                    next.push(incoming);
                  }
                } else {
                  const existingIndex = next.findIndex((entry) => entry.id === incoming.id);
                  if (existingIndex >= 0) {
                    next[existingIndex] = { ...next[existingIndex], ...incoming, isStreaming: false };
                  } else {
                    next.push({ ...incoming, isStreaming: false });
                  }
                }

                return sortMessages(next);
              });

              break;
            }
            case 'speech': {
              if (!event.audio_base64) {
                break;
              }

              setMessages((prev) =>
                prev.map((entry) =>
                  entry.id === event.message_id
                    ? {
                        ...entry,
                        metadata: {
                          ...entry.metadata,
                          hasAudio: true,
                        },
                      }
                    : entry,
                ),
              );

              stopAudioPlayback();
              void playAudioFromBase64(event.audio_base64).catch((error) => {
                console.error('Failed to play assistant audio response', error);
              });

              break;
            }
            case 'quick_actions': {
              setQuickActions(event.quick_actions ?? []);
              break;
            }
            case 'error': {
              setMessages((prev) =>
                sortMessages([
                  ...prev,
                  {
                    id: `error-${Date.now()}`,
                    role: 'system',
                    content: event.error || SYSTEM_ERROR_MESSAGE,
                    createdAt: new Date().toISOString(),
                    metadata: { severity: 'error' },
                  },
                ]),
              );
              break;
            }
            case 'done':
            default:
              break;
          }
        };

        while (enabledRef.current) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          let newlineIndex = buffer.indexOf('\n');

          while (newlineIndex >= 0) {
            const line = buffer.slice(0, newlineIndex).trim();
            buffer = buffer.slice(newlineIndex + 1);

            if (line.length > 0) {
              try {
                const event = JSON.parse(line) as ChatStreamEvent;
                processEvent(event);
              } catch (error) {
                console.error('Failed to parse assistant chat event', error, line);
              }
            }

            newlineIndex = buffer.indexOf('\n');
          }
        }
      } catch (error) {
        if ((error as Error).name === 'AbortError') {
          return;
        }

        console.error('Dashboard assistant chat failed', error);
        setMessages((prev) =>
          sortMessages([
            ...prev,
            {
              id: `error-${Date.now()}`,
              role: 'system',
              content: SYSTEM_ERROR_MESSAGE,
              createdAt: new Date().toISOString(),
              metadata: { severity: 'error', cause: (error as Error).message },
            },
          ]),
        );
      } finally {
        setIsStreaming(false);
        abortControllerRef.current = null;
      }
    },
    [conversationId, playAudioFromBase64, stopAudioPlayback],
  );

  const triggerQuickAction = useCallback(
    async (action: AssistantQuickAction) => {
      if (action.kind === 'chat' && action.message) {
        await sendMessage(action.message, { source: 'quick_action' });
        return;
      }

      if (action.kind === 'narrate_summary' && onLegacySummary) {
        await Promise.resolve(onLegacySummary());
        return;
      }

      if (action.kind === 'narrate_intent' && action.intent_id && onNarrateIntent) {
        await Promise.resolve(onNarrateIntent(action.intent_id));
      }
    },
    [onLegacySummary, onNarrateIntent, sendMessage],
  );

  const sortedMessages = useMemo(() => sortMessages(messages), [messages]);

  return {
    messages: sortedMessages,
    quickActions,
    isStreaming,
    conversationId,
    sendMessage,
    resetConversation,
    triggerQuickAction,
  };
};

export default useDashboardAssistantChat;
