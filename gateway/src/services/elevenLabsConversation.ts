import { env } from "../env";

export type ConversationMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type DashboardAssistantIntentContext = {
  id: string;
  agentId: string;
  agentName: string;
  toolId: string;
  intent?: string | null;
  status: string;
  createdAt: string;
  errorCode?: string | null;
  errorMessage?: string | null;
  response?: unknown;
};

export type DashboardAssistantApprovalContext = {
  id: string;
  agentId: string;
  agentName: string;
  toolId: string;
  status: string;
  kind: string;
  createdAt: string;
  reason?: string | null;
};

export type DashboardAssistantPolicyContext = {
  identifier: string;
  name?: string;
  description?: string;
  file: string;
};

export type DashboardAssistantContext = {
  intents: DashboardAssistantIntentContext[];
  approvals: DashboardAssistantApprovalContext[];
  policies: DashboardAssistantPolicyContext[];
};

export type ConversationTurnRequest = {
  messages: ConversationMessage[];
  context: DashboardAssistantContext;
  metadata?: Record<string, unknown>;
};

export type ConversationTurnResponse = {
  message: string;
  shouldSpeak?: boolean;
  voicePrompt?: string;
};

const ELEVEN_LABS_CONVERSATION_URL = "https://api.elevenlabs.io/v1/convai/chat";

function buildFallbackReply({ context, messages }: ConversationTurnRequest): string {
  const lastUserMessage = [...messages].reverse().find((entry) => entry.role === "user");
  const request = lastUserMessage?.content ?? "";

  const unreadIntents = context.intents?.length ?? 0;
  const pendingApprovals = context.approvals?.length ?? 0;

  const summaryParts: string[] = [];
  if (unreadIntents > 0) {
    summaryParts.push(`I can see ${unreadIntents} recorded intents ready for review.`);
  }
  if (pendingApprovals > 0) {
    summaryParts.push(`There are ${pendingApprovals} approval items queued up.`);
  }
  if (context.policies?.length > 0) {
    const samplePolicy = context.policies[0];
    const policyName =
      typeof samplePolicy?.name === "string" && samplePolicy.name.length > 0
        ? samplePolicy.name
        : typeof samplePolicy?.identifier === "string"
        ? samplePolicy.identifier
        : "one of your policies";
    summaryParts.push(`I also have access to ${policyName} if you have policy questions.`);
  }

  const intro =
    request.length > 0
      ? `I heard you ask: "${request}". I'm still warming up the conversational service, but here is what I can help with right now.`
      : "Hi! I'm Conduit. I'm still warming up the conversational service, but here's what I know right now.";

  return [intro, ...summaryParts].join(" ");
}

export async function sendConversationalTurn(
  request: ConversationTurnRequest,
): Promise<ConversationTurnResponse> {
  const payload = {
    messages: request.messages,
    context: request.context,
    metadata: request.metadata,
  };

  try {
    const response = await fetch(ELEVEN_LABS_CONVERSATION_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "xi-api-key": env.ELEVEN_LABS_API_KEY,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `ElevenLabs conversational API failed: ${response.status} ${response.statusText} - ${errorText}`,
      );
    }

    const data = (await response.json()) as
      | { message?: string; output_text?: string; should_speak?: boolean; voice_prompt?: string }
      | undefined;

    const text = data?.message ?? data?.output_text;
    if (!text || text.trim().length === 0) {
      return {
        message: buildFallbackReply(request),
        shouldSpeak: false,
      };
    }

    return {
      message: text,
      shouldSpeak: Boolean(data?.should_speak),
      voicePrompt: data?.voice_prompt,
    } satisfies ConversationTurnResponse;
  } catch (error) {
    console.error("Failed to complete ElevenLabs conversational turn", error);
    return {
      message: buildFallbackReply(request),
      shouldSpeak: false,
    } satisfies ConversationTurnResponse;
  }
}
