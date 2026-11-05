import { CheckCircle, AlertCircle } from 'lucide-react';

export const demoStates = {
  allow: {
    status: 'allowed',
    label: 'Policy pass',
    color: 'text-emerald-400',
    bgColor: 'bg-emerald-500/10',
    icon: CheckCircle,
    message: 'Policy evaluated: ALLOW',
    detail: 'Agent authenticated, policy permits email to @company.com',
  },
  deny: {
    status: 'denied',
    label: 'Policy block',
    color: 'text-rose-400',
    bgColor: 'bg-rose-500/10',
    icon: AlertCircle,
    message: 'Policy evaluated: DENY',
    detail: 'External domain not in allowlist',
  },
  pending: {
    status: 'pending approval',
    label: 'Needs review',
    color: 'text-amber-300',
    bgColor: 'bg-amber-500/10',
    icon: AlertCircle,
    message: 'Requires human approval',
    detail: 'High-risk operation flagged for review',
  },
};
