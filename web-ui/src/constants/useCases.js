import { Shield, Workflow, MessageSquare, Activity } from 'lucide-react';

export const useCases = [
  {
    id: 'support',
    title: 'Customer support concierge',
    description:
      'Resolve common tickets automatically while routing risky escalations to reviewers with the right context and controls.',
    highlights: ['Policy-enforced CRM access', 'Deterministic human approvals', 'Full transcript capture'],
    category: 'Support',
    icon: MessageSquare,
  },
  {
    id: 'governance',
    title: 'AI policy governance',
    description:
      'Validate every agent action against policy-as-code and ship compliant workflows without slowing the team down.',
    highlights: ['Declarative policy DSL', 'Templated redaction rules', 'Signed request payloads'],
    category: 'Governance',
    icon: Shield,
  },
  {
    id: 'operations',
    title: 'Operational approvals',
    description:
      'Automate low-risk changes while routing sensitive deployments, treasury moves, or HR actions through a lightweight inbox.',
    highlights: ['Expiring credentials', 'Role-aware approvers', 'Timeline of tool calls'],
    category: 'Operations',
    icon: Workflow,
  },
  {
    id: 'monitoring',
    title: 'Real-time observability',
    description:
      'Stream every invocation, redaction, and approval into Gatepoint dashboards to investigate incidents in seconds.',
    highlights: ['Live decision feed', 'Outlier detection', 'Audit-ready exports'],
    category: 'Observability',
    icon: Activity,
  },
];
