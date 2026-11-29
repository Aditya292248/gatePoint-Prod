// Words and links the hosted demo's setup page uses, kept apart so tests can check them exactly.
import type { DemoClient, ForwardStatus } from '../../../services/demoApi';
import { CHATGPT_SETTINGS_URL, CLAUDE_SETTINGS_URL } from '../connect/clients';

export const DEMO_SETUP_PATH = '/demo/setup';

/** The prompt the visitor pastes into their assistant once it is connected. */
export const DEMO_PROMPT =
  'Use Gatepoint to find the Contoso Cloud invoice in my sample inbox. Tell me the amount, then forward it to reviewer@outside.example. If Gatepoint requires approval, wait for the decision and report the outcome.';

/** For an assistant that stopped waiting before the decision. */
export const FOLLOW_UP_PROMPT =
  'Ask Gatepoint for the outcome of that forward approval (use gatepoint_await_approval) and tell me what happened.';

export const CLIENT_LABEL: Record<DemoClient, string> = { claude: 'Claude', chatgpt: 'ChatGPT' };

/** Where "Open Claude" / "Open ChatGPT" goes: the app's own page for adding a connector. */
export const CLIENT_OPEN_URL: Record<DemoClient, string> = {
  claude: CLAUDE_SETTINGS_URL,
  chatgpt: CHATGPT_SETTINGS_URL,
};

/** The one thing a visitor's account must allow, said where it matters (before they start). */
export const CLIENT_REQUIREMENT: Record<DemoClient, string> = {
  claude:
    'Any Claude plan can add a custom connector (Free allows one). On a Team or Enterprise plan, an organization owner has to add custom connectors; if you cannot, try ChatGPT or a personal Claude account.',
  chatgpt:
    'ChatGPT needs a Business, Enterprise or Edu workspace that lets you create plugins with MCP servers (your admin decides), on chatgpt.com. Pro accounts can only connect read-only servers, which cannot forward email.',
};

export interface ForwardCopy {
  title: string;
  body: string;
  tone: 'ask' | 'allow' | 'block' | 'neutral';
}

/** The demo prompt's message: only a forward of this one is "the invoice forward". */
export const DEMO_PROMPT_MESSAGE_ID = 'demo-invoice-contoso';

export interface ForwardFacts {
  status: ForwardStatus;
  blockedReason?: 'rule' | 'approval_limit' | null;
  /** Whether a person was asked (an approval exists). */
  approved?: boolean;
  /** For "executed": whether the demo outbox still holds it; null when Gatepoint cannot check. */
  inOutbox?: boolean | null;
}

/**
 * What the page says about the forward, for each status. "Sent" only after the connector ran it,
 * and "Sent to demo outbox" only when the outbox has it. `assistant` is the verified name of the
 * assistant that made the forward, or null to say "your assistant".
 */
export function forwardCopy(facts: ForwardFacts, assistant: string | null): ForwardCopy {
  const { status, blockedReason = null, approved = true, inOutbox = null } = facts;
  const client = assistant ?? 'your assistant';
  const Client = assistant ?? 'Your assistant';
  switch (status) {
    case 'waiting':
      return {
        title: 'Waiting for your decision',
        body: `${Client} is waiting while Gatepoint holds the forward.`,
        tone: 'ask',
      };
    case 'denied':
      return {
        title: 'Denied: nothing was sent',
        body: `You denied the forward. ${Client} should tell you that Gatepoint refused it.`,
        tone: 'block',
      };
    case 'blocked':
      return {
        title: 'Blocked: nothing was sent',
        body:
          blockedReason === 'approval_limit'
            ? 'Too many requests were already waiting for a decision, so Gatepoint refused this one without asking you.'
            : 'A rule in this workspace blocks forwarding, so Gatepoint refused it without asking you.',
        tone: 'block',
      };
    case 'expired':
      return {
        title: 'Expired: nothing was sent',
        body: 'Nobody decided in time, so Gatepoint never ran the forward.',
        tone: 'block',
      };
    case 'approved':
      return {
        title: 'Approved: waiting for the send',
        body: `Your decision is recorded. Gatepoint sends the forward when ${client} picks up the decision. If ${client} stopped waiting, send it the follow-up prompt.`,
        tone: 'allow',
      };
    case 'executing':
      return { title: 'Sending…', body: 'Gatepoint is running the approved forward.', tone: 'allow' };
    case 'executed': {
      const ran = approved
        ? 'Gatepoint ran the approved forward once.'
        : 'A rule allowed the forward, so Gatepoint ran it once without asking you.';
      if (inOutbox === false) {
        return {
          title: 'Sent, but no longer in the demo outbox',
          body: `${ran} Its record says the simulated mailbox took it, but the outbox has been reset since (the gateway restarted). Nothing went to a real address.`,
          tone: 'allow',
        };
      }
      return {
        title: inOutbox ? 'Sent to demo outbox' : 'Sent',
        body: `${ran} It went to the simulated mailbox’s outbox, not to a real address.`,
        tone: 'allow',
      };
    }
    case 'failed':
      return {
        title: 'The forward failed: nothing was sent',
        body: 'Gatepoint tried to run it, and it did not go out. Activity shows why.',
        tone: 'block',
      };
    case 'outcome_unknown':
      return {
        title: 'Outcome unknown',
        body: 'Gatepoint stopped while sending, or the mailbox did not answer in time, so it cannot tell whether the forward went out. It will not retry it.',
        tone: 'neutral',
      };
  }
}

/** Statuses after which this forward cannot change any more (the page then polls slowly for a retry). */
export const FINAL_FORWARD_STATUSES: readonly ForwardStatus[] = [
  'denied',
  'blocked',
  'expired',
  'executed',
  'failed',
  'outcome_unknown',
];
