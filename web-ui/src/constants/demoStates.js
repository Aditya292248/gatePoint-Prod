import { AlertCircle, CheckCircle, XCircle } from 'lucide-react';

// The three answers a Permissions rule can give, each shown on a Gmail action the connector really
// has. Used by the hero's example card and the "How it works" section.
export const demoStates = {
  allow: {
    label: 'Allow',
    status: 'Runs right away',
    action: 'gmail.search_messages',
    color: 'text-emerald-400',
    border: 'border-emerald-400/40',
    bgColor: 'bg-emerald-500/10',
    icon: CheckCircle,
    message: 'Search messages',
    detail: 'Reading and searching mail is allowed by default.',
  },
  ask: {
    label: 'Ask me',
    status: 'Waits for you',
    action: 'gmail.forward',
    color: 'text-amber-300',
    border: 'border-amber-400/40',
    bgColor: 'bg-amber-500/10',
    icon: AlertCircle,
    message: 'Forward a message',
    detail: 'The call waits in your Approvals inbox until you approve or deny it.',
  },
  block: {
    label: 'Block',
    status: 'Refused',
    action: 'gmail.forward',
    color: 'text-rose-400',
    border: 'border-rose-500/40',
    bgColor: 'bg-rose-500/10',
    icon: XCircle,
    message: 'Forward a message',
    detail: 'A rule blocks forwarding when a recipient is outside your domains.',
  },
};
