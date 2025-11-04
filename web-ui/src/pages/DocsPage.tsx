import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Code,
  Copy,
  FileText,
  Layers,
  Play,
  Search,
  Server,
  Shield,
  Sparkles
} from 'lucide-react';
import Navbar from '../components/layout/Navbar';

interface NavigationItem {
  id: string;
  title: string;
  icon: React.ElementType;
}

interface NavigationGroup {
  category: string;
  items: NavigationItem[];
}

const DocsPage: React.FC = () => {
  const [activeSection, setActiveSection] = useState<string>('getting-started');
  const [searchQuery, setSearchQuery] = useState('');

  const navigationItems: NavigationGroup[] = useMemo(
    () => [
      {
        category: 'Get started',
        items: [
          { id: 'getting-started', title: 'Overview', icon: Play },
          { id: 'installation', title: 'Installation', icon: Server },
          { id: 'quick-start', title: 'Quick Start', icon: Code }
        ]
      },
      {
        category: 'Core concepts',
        items: [
          { id: 'partner-sdk', title: 'Partner SDK', icon: Layers },
          { id: 'policy-management', title: 'Policy Engine', icon: Shield },
          { id: 'security', title: 'Security', icon: Shield },
          { id: 'examples', title: 'Examples', icon: FileText }
        ]
      },
      {
        category: 'Resources',
        items: [
          { id: 'testing', title: 'Testing', icon: CheckCircle },
          { id: 'api-reference', title: 'API Reference', icon: BookOpen }
        ]
      }
    ],
    []
  );

  const displayedNavigation = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();

    if (!normalizedQuery) {
      return navigationItems;
    }

    return navigationItems
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => item.title.toLowerCase().includes(normalizedQuery))
      }))
      .filter((group) => group.items.length > 0);
  }, [navigationItems, searchQuery]);

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text).catch(() => {
      // best effort copy - silently ignore failures
    });
  };

  const SectionCard: React.FC<{
    icon: React.ElementType;
    title: string;
    description: string;
    footer?: React.ReactNode;
    children?: React.ReactNode;
  }> = ({ icon: Icon, title, description, footer, children }) => (
    <div className="rounded-3xl border border-gp-muted/60 bg-[#0e0e0e]/90 p-8 shadow-[0_30px_80px_-60px_rgba(0,0,0,0.8)]">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-gp-muted/60 bg-[#070707] text-gp-primary">
            <Icon className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-xl font-semibold text-white">{title}</h2>
            <p className="mt-1 text-sm text-gray-400">{description}</p>
          </div>
        </div>
        <Sparkles className="hidden h-5 w-5 text-gp-primary/70 md:block" />
      </div>
      {children ? <div className="mt-6 space-y-5 text-sm text-gray-300">{children}</div> : null}
      {footer ? <div className="mt-6 border-t border-gp-muted/40 pt-4 text-sm text-gray-400">{footer}</div> : null}
    </div>
  );

  const CommandBlock: React.FC<{ command: string; label?: string }> = ({ command, label }) => (
    <div className="relative">
      <pre className="rounded-2xl border border-gp-muted/60 bg-[#070707] p-5 text-sm font-mono text-gp-highlight/90">
        {command}
      </pre>
      <button
        type="button"
        onClick={() => copyToClipboard(command)}
        className="absolute right-3 top-3 inline-flex items-center gap-2 rounded-lg border border-gp-muted/60 bg-[#0e0e0e] px-3 py-1 text-xs font-semibold text-gray-300 transition hover:border-gp-primary/50 hover:text-white"
      >
        <Copy className="h-3.5 w-3.5" />
        {label ?? 'Copy'}
      </button>
    </div>
  );

  const getActiveContent = () => {
    switch (activeSection) {
      case 'getting-started':
        return (
          <div className="space-y-8">
            <SectionCard
              icon={Play}
              title="Welcome to Gatepoint"
              description="Gatepoint is the hosted trust layer your agents call before reaching critical tools."
              footer="Looking for the old Conduit docs? Gatepoint replaces them with hosted policy enforcement, approval routing, and real-time monitoring."
            >
              <p>
                Install the CLI, enroll your tenant, and let Gatepoint broker access. Every invocation is authenticated with Ed25519 signatures, evaluated against your policies, and logged for later review.
              </p>
              <p>
                You keep building agents; Gatepoint keeps the invocation flow trustworthy.
              </p>
            </SectionCard>
            <SectionCard
              icon={Shield}
              title="Core workflow"
              description="The Gatepoint gateway runs in our cloud and validates every request from your agent."
            >
              <ol className="list-decimal space-y-3 pl-5 text-gray-300">
                <li>Your agent signs a request with the private key issued by Gatepoint.</li>
                <li>The request is sent to Gatepoint for policy evaluation and optional human approval.</li>
                <li>Gatepoint proxies the call to your tool only when the policy engine returns <span className="text-emerald-400 font-medium">ALLOW</span>.</li>
              </ol>
            </SectionCard>
          </div>
        );
      case 'installation':
        return (
          <div className="space-y-8">
            <SectionCard
              icon={Server}
              title="Install the CLI"
              description="Use npm to install the Gatepoint CLI globally or run through npx."
            >
              <CommandBlock command={`npm install -g gatepoint`} label="Copy command" />
              <p>Prefer a one-off run? Use the <code className="text-gp-highlight/90">npx</code> commands in the quick start section.</p>
            </SectionCard>
            <SectionCard
              icon={ClipboardCopy}
              title="Provision credentials"
              description="Generate your tenant keys directly from the CLI."
            >
              <CommandBlock command={`gatepoint init --tenant your-tenant-id`} />
              <p className="text-gray-400">
                The CLI stores encrypted credentials locally and shares the public key with Gatepoint so requests can be verified.
              </p>
            </SectionCard>
          </div>
        );
      case 'quick-start':
        return (
          <div className="space-y-8">
            <SectionCard
              icon={Code}
              title="Bootstrap an agent"
              description="Scaffold a Gatepoint-ready agent workspace in minutes."
            >
              <CommandBlock command={`npx gatepoint create-agent`} />
              <p>Answer a few prompts and the CLI provisions signing keys, a starter policy, and environment variables for you.</p>
            </SectionCard>
            <SectionCard
              icon={Layers}
              title="Integrate an existing agent"
              description="Wire an existing codebase to Gatepoint without recreating anything."
            >
              <CommandBlock command={`npx gatepoint integrate`} />
              <p>The wizard inspects your project, injects middleware for the SDK, and confirms the callback URLs Gatepoint should use.</p>
            </SectionCard>
          </div>
        );
      case 'partner-sdk':
        return (
          <div className="space-y-8">
            <SectionCard
              icon={Layers}
              title="TypeScript-first SDK"
              description="Gatepoint ships a typed SDK that signs requests and handles retries."
            >
              <p>
                Import the SDK into your agent runtime and construct a <code className="text-gp-highlight/90">GatepointClient</code>. The client automatically attaches tenant, agent, and request metadata so policies have the full context they need.
              </p>
              <CommandBlock
                command={`import { GatepointClient } from '@gatepoint/sdk';

const client = new GatepointClient({
  agentId: 'status-bot',
  baseUrl: 'https://api.gatepoint.io',
  tenantId: process.env.GATEPOINT_TENANT_ID!,
  privateKey: process.env.GATEPOINT_AGENT_PRIVATE_KEY!
});`}
                label="Copy snippet"
              />
            </SectionCard>
            <SectionCard
              icon={Sparkles}
              title="Automatic telemetry"
              description="Every SDK call is instrumented for dashboards and approvals."
            >
              <p>
                The SDK emits traces that show up instantly in the Gatepoint workspace. Use them to understand request volume, policy outcomes, and approval latency.
              </p>
            </SectionCard>
          </div>
        );
      case 'policy-management':
        return (
          <div className="space-y-8">
            <SectionCard
              icon={Shield}
              title="Author policies"
              description="Gatepoint policies are declarative and versioned."
            >
              <p>
                Create policies in YAML or JSON using the CLI or dashboard editor. Gatepoint stores every revision so you can stage updates, request reviews, and roll back instantly.
              </p>
            </SectionCard>
            <SectionCard
              icon={AlertTriangle}
              title="Decision states"
              description="Policies produce <span className='text-emerald-400 font-semibold'>ALLOW</span>, <span className='text-amber-300 font-semibold'>REVIEW</span>, or <span className='text-rose-400 font-semibold'>DENY</span> outcomes."
            >
              <p>
                Use <span className="text-emerald-400 font-medium">ALLOW</span> for approved flows, route sensitive operations through <span className="text-amber-300 font-medium">REVIEW</span> with just-in-time approvals, and block unsafe calls with <span className="text-rose-400 font-medium">DENY</span>.
              </p>
            </SectionCard>
          </div>
        );
      case 'security':
        return (
          <div className="space-y-8">
            <SectionCard
              icon={Shield}
              title="Cryptographic guarantees"
              description="Requests are signed with Ed25519 and verified server-side."
            >
              <p>
                Gatepoint rotates credentials on your schedule and exposes signing audits so you can prove which agent originated every action.
              </p>
            </SectionCard>
            <SectionCard
              icon={AlertTriangle}
              title="Human-in-the-loop"
              description="Escalate sensitive actions to human approvers."
            >
              <p>
                Configure approval queues per tool. Reviewers receive full request context, can approve inline, or send feedback back to the agent owner.
              </p>
            </SectionCard>
          </div>
        );
      case 'examples':
        return (
          <div className="space-y-8">
            <SectionCard
              icon={FileText}
              title="Starter templates"
              description="Cloneable repositories that pair Gatepoint with popular agent runtimes."
            >
              <ul className="space-y-3 text-sm text-gray-300">
                <li className="rounded-2xl border border-gp-muted/50 bg-[#070707] p-4">Next.js agent portal with approval queue</li>
                <li className="rounded-2xl border border-gp-muted/50 bg-[#070707] p-4">LangChain tool runner secured by Gatepoint</li>
                <li className="rounded-2xl border border-gp-muted/50 bg-[#070707] p-4">Incident response assistant wired to Slack and Jira</li>
              </ul>
            </SectionCard>
            <SectionCard
              icon={BookOpen}
              title="Playground"
              description="Use the dashboard playground to test policy outcomes without writing code."
            >
              <p>
                Send sample requests, experiment with policy branches, and export the resulting documents straight to version control.
              </p>
            </SectionCard>
          </div>
        );
      case 'testing':
        return (
          <div className="space-y-8">
            <SectionCard
              icon={CheckCircle}
              title="Simulate tool calls"
              description="Gatepoint records every simulated call alongside production traffic."
            >
              <p>
                Generate synthetic requests for regression testing and compare policy decisions before you promote changes.
              </p>
            </SectionCard>
            <SectionCard
              icon={AlertTriangle}
              title="Alerting"
              description="Route anomalies to PagerDuty, Slack, or email."
            >
              <p>
                Configure thresholds for spike detection, repeated denials, or approval backlogs. Gatepoint notifies your on-call teams in real time.
              </p>
            </SectionCard>
          </div>
        );
      case 'api-reference':
        return (
          <div className="space-y-8">
            <SectionCard
              icon={BookOpen}
              title="REST API"
              description="Interact with Gatepoint programmatically for automation."
            >
              <p>
                Use the REST API to manage agents, rotate credentials, and fetch audit trails. Every endpoint is protected with the same key material as your runtime integrations.
              </p>
            </SectionCard>
            <SectionCard
              icon={FileText}
              title="Webhook events"
              description="Subscribe to policy decisions, approvals, and audit events."
            >
              <p>
                Register webhook targets from the dashboard or API. Events are signed and replay-protected so you can trust every callback Gatepoint sends.
              </p>
            </SectionCard>
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <div className="min-h-screen bg-gp-background text-white">
      <div className="absolute inset-0 bg-gp-radial opacity-60" aria-hidden="true" />
      <div className="relative">
        <Navbar />
        <main className="mx-auto max-w-7xl px-6 py-16">
          <div className="grid gap-10 lg:grid-cols-[280px_minmax(0,1fr)]">
            <aside className="space-y-6">
              <div className="rounded-3xl border border-gp-primary/20 bg-[#0e0e0e]/95 p-6 shadow-[0_30px_80px_-55px_rgba(58,140,255,0.7)]">
                <h1 className="text-2xl font-semibold text-gp-primary">Gatepoint Documentation</h1>
                <p className="mt-2 text-sm text-gray-400">
                  Everything you need to connect your agents to the Gatepoint trust layer.
                </p>
                <div className="mt-5 flex items-center gap-2 rounded-2xl border border-gp-muted/60 bg-[#070707] px-3 py-2">
                  <Search className="h-4 w-4 text-gray-500" />
                  <input
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Search sections"
                    className="w-full bg-transparent text-sm text-gray-300 placeholder:text-gray-500 focus:outline-none"
                  />
                </div>
              </div>
              <nav className="rounded-3xl border border-gp-muted/70 bg-[#0e0e0e]/90 p-5">
                {displayedNavigation.length === 0 ? (
                  <p className="text-sm text-gray-500">No sections match “{searchQuery}”.</p>
                ) : (
                  displayedNavigation.map((group) => (
                    <div key={group.category} className="mb-6 last:mb-0">
                      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.3em] text-gray-500">
                        <ChevronDown className="h-3 w-3" />
                        {group.category}
                      </div>
                      <div className="mt-3 space-y-2">
                        {group.items.map((item) => {
                          const isActive = item.id === activeSection;
                          const ItemIcon = item.icon;

                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => setActiveSection(item.id)}
                              className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-left text-sm font-medium transition ${
                                isActive
                                  ? 'border-gp-primary/60 bg-gp-primary/10 text-white shadow-[0_15px_40px_-30px_rgba(58,140,255,0.9)]'
                                  : 'border-transparent bg-[#070707] text-gray-400 hover:border-gp-primary/40 hover:text-white'
                              }`}
                            >
                              <span className="flex items-center gap-3">
                                <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-gp-muted/50 bg-[#0e0e0e] text-gp-primary/80">
                                  <ItemIcon className="h-4 w-4" />
                                </span>
                                {item.title}
                              </span>
                              <ChevronRight className={`h-4 w-4 transition ${isActive ? 'text-gp-primary' : 'text-gray-600'}`} />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </nav>
            </aside>
            <section className="space-y-8">
              {getActiveContent()}
            </section>
          </div>
        </main>
      </div>
    </div>
  );
};

export default DocsPage;
