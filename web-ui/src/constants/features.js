import { Shield, Lock, CheckCircle, FileText, Code, AlertCircle } from 'lucide-react';

export const features = [
  {
    id: 1,
    title: 'Cryptographic Auth',
    description: 'Ed25519 signatures ensure only authorized agents can access your tools. No API keys to leak.',
    icon: Shield,
    color: 'from-purple-500 to-purple-700',
    hoverColor: 'hover:border-purple-500/50 hover:shadow-purple-500/20',
    bgGradient: 'from-purple-500/5'
  },
  {
    id: 2,
    title: 'Policy Engine',
    description: 'Fine-grained access control with declarative policies. Define who can do what, when, and where.',
    icon: Lock,
    color: 'from-blue-500 to-blue-700',
    hoverColor: 'hover:border-blue-500/50 hover:shadow-blue-500/20',
    bgGradient: 'from-blue-500/5'
  },
  {
    id: 3,
    title: 'Human-in-the-Loop',
    description: 'Require approval for sensitive operations. Get notified and review before execution.',
    icon: CheckCircle,
    color: 'from-green-500 to-green-700',
    hoverColor: 'hover:border-green-500/50 hover:shadow-green-500/20',
    bgGradient: 'from-green-500/5'
  },
  {
    id: 4,
    title: 'Audit Logs',
    description: 'Complete audit trail of every agent action. Track what happened, when, and by whom.',
    icon: FileText,
    color: 'from-orange-500 to-orange-700',
    hoverColor: 'hover:border-orange-500/50 hover:shadow-orange-500/20',
    bgGradient: 'from-orange-500/5'
  },
  {
    id: 5,
    title: 'Developer Friendly',
    description: 'Simple SDK with TypeScript support. Get up and running in minutes, not days.',
    icon: Code,
    color: 'from-yellow-500 to-yellow-700',
    hoverColor: 'hover:border-yellow-500/50 hover:shadow-yellow-500/20',
    bgGradient: 'from-yellow-500/5'
  },
  {
    id: 6,
    title: 'Real-time Monitoring',
    description: 'Monitor agent activity in real-time. Get alerts when policies are violated or anomalies detected.',
    icon: AlertCircle,
    color: 'from-pink-500 to-pink-700',
    hoverColor: 'hover:border-pink-500/50 hover:shadow-pink-500/20',
    bgGradient: 'from-pink-500/5'
  }
];
