import { CheckCircle, AlertCircle } from 'lucide-react';

export const demoStates = {
  allow: {
    status: 'allowed',
    color: 'text-green-400',
    bgColor: 'bg-green-500/10',
    icon: CheckCircle,
    message: 'Policy evaluated: ALLOW',
    detail: 'Agent authenticated, policy permits email to @company.com'
  },
  deny: {
    status: 'denied',
    color: 'text-red-400',
    bgColor: 'bg-red-500/10',
    icon: AlertCircle,
    message: 'Policy evaluated: DENY',
    detail: 'External domain not in allowlist'
  },
  pending: {
    status: 'pending approval',
    color: 'text-yellow-400',
    bgColor: 'bg-yellow-500/10',
    icon: AlertCircle,
    message: 'Requires human approval',
    detail: 'High-risk operation flagged for review'
  }
};
