import { Shield, Lock, CheckCircle, FileText, Code, AlertCircle } from 'lucide-react';

export const features = [
  {
    id: 1,
    title: 'Cryptographic Auth',
    description:
      'Ed25519 signatures ensure only authorized agents can access your tools. No shared secrets to leak.',
    icon: Shield,
    accent: 'from-gp-primary/45 via-gp-primary/10 to-transparent',
    iconColor: 'text-gp-primary'
  },
  {
    id: 2,
    title: 'Policy Engine',
    description:
      'Fine-grained access control with declarative policies. Define who can do what, when, and where.',
    icon: Lock,
    accent: 'from-gp-primary/35 via-gp-highlight/20 to-transparent',
    iconColor: 'text-gp-highlight'
  },
  {
    id: 3,
    title: 'Human-in-the-Loop',
    description:
      'Require approval for sensitive operations. Keep humans in the loop for high-impact actions.',
    icon: CheckCircle,
    accent: 'from-emerald-400/35 via-emerald-400/15 to-transparent',
    iconColor: 'text-emerald-300'
  },
  {
    id: 4,
    title: 'Audit Logs',
    description:
      'Maintain a complete audit trail for every agent action. Inspect what happened, when, and by whom.',
    icon: FileText,
    accent: 'from-gp-primary/30 via-gp-primary/10 to-transparent',
    iconColor: 'text-gp-primary'
  },
  {
    id: 5,
    title: 'Developer Friendly',
    description:
      'Ship SDK-backed workflows with first-class TypeScript support, tracing, and observability.',
    icon: Code,
    accent: 'from-gp-highlight/30 via-gp-highlight/15 to-transparent',
    iconColor: 'text-gp-highlight'
  },
  {
    id: 6,
    title: 'Real-time Monitoring',
    description:
      'Monitor agent activity live. Trigger alerts when policies are violated or anomalies detected.',
    icon: AlertCircle,
    accent: 'from-amber-400/30 via-amber-300/15 to-transparent',
    iconColor: 'text-amber-300'
  }
];
