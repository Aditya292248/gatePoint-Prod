import { FileText, Forward, Inbox, ShieldAlert } from 'lucide-react';

// Each use case is built only from the Gmail actions the connector has today.
export const useCases = [
  {
    id: 'triage',
    title: 'Inbox triage',
    description:
      'Let your assistant search your mail and read messages to tell you what needs attention. Reading is allowed by default.',
    highlights: ['Search messages and read a message', 'Change the rule per agent', 'Every call in the activity log'],
    category: 'Read',
    icon: Inbox,
  },
  {
    id: 'drafting',
    title: 'Reply drafts',
    description:
      'Your assistant writes replies as Gmail drafts. Nothing is sent: you review and send them from Gmail yourself.',
    highlights: ['Drafts stay in your Drafts folder', 'Asks you first by default', 'Set Allow once you trust it'],
    category: 'Write',
    icon: FileText,
  },
  {
    id: 'forwarding',
    title: 'Forwarding with approval',
    description:
      'When your assistant wants to forward a message, Gatepoint holds the call and shows you who it goes to before anything leaves your mailbox.',
    highlights: ['Recipients shown before you decide', 'Approve or deny from the inbox', 'Unanswered requests expire'],
    category: 'Share',
    icon: Forward,
  },
  {
    id: 'injection',
    title: 'Prompt-injection defense',
    description:
      'An email can tell your assistant to send your data elsewhere. Your rules apply to the call, not the prompt, so a misled assistant still has to ask you.',
    highlights: [
      'Block forwarding outside your domains',
      'Held and blocked calls are recorded',
      'Revoke an agent from the dashboard',
    ],
    category: 'Defend',
    icon: ShieldAlert,
  },
];
