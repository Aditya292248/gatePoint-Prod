import { Shield, Lock, CheckCircle, FileText, Code, AlertCircle } from 'lucide-react';

export const features = [
  {
    id: 1,
    title: 'Scoped Agent Access',
    description:
      'Agents sign in with OAuth or a revocable grant token. The gateway holds your tool credentials, so agents never see them.',
    icon: Shield,
    iconColor: 'text-gp-primary',
  },
  {
    id: 2,
    title: 'Policy Engine',
    description: 'Fine-grained access control with declarative policies. Define who can do what, when, and where.',
    icon: Lock,
    iconColor: 'text-gp-highlight',
  },
  {
    id: 3,
    title: 'Human-in-the-Loop',
    description: 'Require approval for sensitive operations. Keep humans in the loop for high-impact actions.',
    icon: CheckCircle,
    iconColor: 'text-emerald-300',
  },
  {
    id: 4,
    title: 'Audit Logs',
    description: 'Maintain a complete audit trail for every agent action. Inspect what happened, when, and by whom.',
    icon: FileText,
    iconColor: 'text-gp-primary',
  },
  {
    id: 5,
    title: 'Developer Friendly',
    description: 'Ship SDK-backed workflows with first-class TypeScript support, tracing, and observability.',
    icon: Code,
    iconColor: 'text-gp-highlight',
  },
  {
    id: 6,
    title: 'Real-time Monitoring',
    description: 'Monitor agent activity live. Trigger alerts when policies are violated or anomalies detected.',
    icon: AlertCircle,
    iconColor: 'text-amber-300',
  },
];
