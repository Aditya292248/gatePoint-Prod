import { openai } from "./openai";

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

const MAX_CONTEXT_ITEMS = 8;
const MAX_CONTEXT_FIELD_LENGTH = 280;

function sanitizeSnippet(value: unknown): string {
  if (value == null) {
    return "";
  }

  if (typeof value === "string") {
    return value.length > MAX_CONTEXT_FIELD_LENGTH ? `${value.slice(0, MAX_CONTEXT_FIELD_LENGTH)}…` : value;
  }

  try {
    const json = JSON.stringify(value);
    return json.length > MAX_CONTEXT_FIELD_LENGTH ? `${json.slice(0, MAX_CONTEXT_FIELD_LENGTH)}…` : json;
  } catch (error) {
    return String(value);
  }
}

function normalizeContext(context: DashboardAssistantContext): DashboardAssistantContext {
  const intents = Array.isArray(context.intents) ? context.intents.slice(0, MAX_CONTEXT_ITEMS) : [];
  const approvals = Array.isArray(context.approvals) ? context.approvals.slice(0, MAX_CONTEXT_ITEMS) : [];
  const policies = Array.isArray(context.policies) ? context.policies.slice(0, MAX_CONTEXT_ITEMS) : [];

  return {
    intents: intents.map((intent) => ({
      id: intent.id,
      agentId: intent.agentId,
      agentName: sanitizeSnippet(intent.agentName),
      toolId: intent.toolId,
      intent: sanitizeSnippet(intent.intent),
      status: intent.status,
      createdAt: intent.createdAt,
      errorCode: intent.errorCode,
      errorMessage: sanitizeSnippet(intent.errorMessage),
      response: undefined,
    })),
    approvals: approvals.map((approval) => ({
      id: approval.id,
      agentId: approval.agentId,
      agentName: sanitizeSnippet(approval.agentName),
      toolId: approval.toolId,
      status: approval.status,
      kind: approval.kind,
      createdAt: approval.createdAt,
      reason: sanitizeSnippet(approval.reason),
    })),
    policies: policies.map((policy) => ({
      identifier: policy.identifier,
      name: sanitizeSnippet(policy.name),
      description: sanitizeSnippet(policy.description),
      file: policy.file,
    })),
  } satisfies DashboardAssistantContext;
}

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
      ? `I heard you ask: "${request}". Here's what I can help with right now.`
      : "Hi! I'm Conduit. Here's what I know right now.";

  return [intro, ...summaryParts].join(" ");
}

export async function sendConversationalTurn(
  request: ConversationTurnRequest,
): Promise<ConversationTurnResponse> {
  const latestUserMessage = [...request.messages]
    .reverse()
    .find((entry) => entry.role === "user")?.content;

  if (!latestUserMessage?.trim()) {
    return {
      message: buildFallbackReply(request),
      shouldSpeak: false,
    } satisfies ConversationTurnResponse;
  }

  const normalizedContext = normalizeContext(request.context);

  const systemPrompt = [
    "You are Conduit, an expert assistant for enterprise AI agent operators speaking aloud in a friendly, confident tone.",
    "Use the JSON context about intents, approvals, and policies to answer questions in natural speech that would sound good when read out loud.",
    "Keep answers very brief—ideally two or three sentences under 80 words total—unless the admin explicitly asks for more detail.",
    "Prefer short conversational sentences instead of bullet lists or markdown unless the user explicitly asks for that format.",
    "Reference specific agents or policies when it helps, offer a practical next step, and be honest when information is missing instead of guessing.",
  ].join("\n");

  const contextMessage = {
    role: "system" as const,
    content: `Context JSON:\n${JSON.stringify(normalizedContext)}`,
  };

  const conversationMessages = request.messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));

  const input = [
    { role: "system" as const, content: systemPrompt },
    contextMessage,
    ...conversationMessages,
  ];

  try {
    const response = await openai.responses.create({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      max_output_tokens: 400,
      input,
    });

    let text: string | undefined = undefined;

    if (typeof response.output_text === "string" && response.output_text.trim().length > 0) {
      text = response.output_text;
    } else if (Array.isArray(response.output)) {
      for (const output of response.output) {
        if (output.type === "message") {
          for (const item of output.content ?? []) {
            if (item.type === "output_text" && item.text.trim().length > 0) {
              text = item.text;
              break;
            }
          }
        }

        if (text) {
          break;
        }
      }
    }

    const resolved = text?.trim();

    if (!resolved) {
      return {
        message: buildFallbackReply(request),
        shouldSpeak: false,
      } satisfies ConversationTurnResponse;
    }

    return {
      message: resolved,
      shouldSpeak: true,
    } satisfies ConversationTurnResponse;
  } catch (error) {
    console.error("Failed to complete OpenAI conversational turn", error);
    return {
      message: buildFallbackReply(request),
      shouldSpeak: false,
    } satisfies ConversationTurnResponse;
  }
}
