import { CheckCircle, FileText, KeyRound, Lock, Mail, Shield } from 'lucide-react';

// Only what the gateway does today. `items` renders as a list under the description.
export const features = [
  {
    id: 1,
    title: 'Scoped agent access',
    description:
      'Agents sign in with OAuth or a revocable grant token. The gateway runs every tool call itself, so agents never hold your credentials.',
    icon: Shield,
    iconColor: 'text-gp-primary',
  },
  {
    id: 2,
    title: 'Permission grid',
    description:
      'Set Allow, Ask me or Block for each agent and action, with conditions such as asking first when a recipient is outside your domains.',
    icon: Lock,
    iconColor: 'text-gp-highlight',
  },
  {
    id: 3,
    title: 'Approval inbox',
    description:
      'Calls set to Ask me wait in your dashboard inbox until you approve or deny them. Requests nobody answers expire.',
    icon: CheckCircle,
    iconColor: 'text-emerald-300',
  },
  {
    id: 4,
    title: 'Tamper-evident audit log',
    description:
      'Every decision is appended to a hash-chained log. Save signed checkpoints to show later that it was not edited.',
    icon: FileText,
    iconColor: 'text-gp-primary',
  },
  {
    id: 5,
    title: 'Credential vault',
    description:
      'Your Google sign-in is stored encrypted in the gateway. Disconnect Gmail from the dashboard to revoke it at Google.',
    icon: KeyRound,
    iconColor: 'text-gp-highlight',
  },
  {
    id: 6,
    title: 'Gmail actions',
    description: 'Gmail is the one connected tool today. Your assistant can:',
    items: [
      'Search messages',
      'Read a message',
      'Create a draft (it is not sent)',
      'Forward a message, after you approve it',
    ],
    icon: Mail,
    iconColor: 'text-amber-300',
  },
];
