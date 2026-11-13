import React, { useMemo, useState } from 'react';
import { AlertTriangle, BookOpen, Check, Code, Copy, FileText, Play, Search, Settings, Shield } from 'lucide-react';
import Navbar from '../components/layout/Navbar';

const navigationItems = [
  {
    category: 'Get started',
    items: [
      { id: 'getting-started', title: 'Overview', icon: BookOpen },
      { id: 'installation', title: 'Installation', icon: Play },
      { id: 'quick-start', title: 'Quick Start', icon: Code },
    ],
  },
  {
    category: 'Core concepts',
    items: [
      { id: 'partner-sdk', title: 'Partner SDK', icon: Settings },
      { id: 'policy-management', title: 'AI Policy Builder', icon: Shield },
      { id: 'security', title: 'Security', icon: Shield },
      { id: 'examples', title: 'Examples', icon: FileText },
    ],
  },
  {
    category: 'Resources',
    items: [
      { id: 'testing', title: 'Testing', icon: AlertTriangle },
      { id: 'api-reference', title: 'API Reference', icon: FileText },
    ],
  },
];

const StepItem: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="flex items-start gap-3">
    <div className="mt-1 h-2 w-2 rounded-full bg-gp-primary" />
    <div>
      <p className="text-sm font-semibold text-white">{title}</p>
      <p className="text-sm text-gray-400">{children}</p>
    </div>
  </div>
);

const InfoCard: React.FC<{ title: string; items: string[] }> = ({ title, items }) => (
  <article className="rounded-2xl border border-gp-neutral-border bg-[#0c0c0c] p-6">
    <h3 className="text-base font-semibold text-white">{title}</h3>
    <ul className="mt-4 space-y-3 text-sm text-gray-300">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-3">
          <span className="mt-2 inline-flex h-2 w-2 rounded-full bg-gp-primary" />
          <span className="text-gray-400">{item}</span>
        </li>
      ))}
    </ul>
  </article>
);

const SecurityCard: React.FC<{ title: string; copy: string }> = ({ title, copy }) => (
  <div className="rounded-2xl border border-gp-neutral-border bg-[#0c0c0c] p-6">
    <h3 className="text-base font-semibold text-white">{title}</h3>
    <p className="mt-2 text-sm text-gray-400">{copy}</p>
  </div>
);

const ExampleCard: React.FC<{ title: string; description: string; highlights: string[] }> = ({
  title,
  description,
  highlights,
}) => (
  <article className="rounded-2xl border border-gp-neutral-border bg-[#0c0c0c] p-6">
    <div className="flex items-start justify-between gap-4">
      <div>
        <h3 className="text-lg font-semibold text-white">{title}</h3>
        <p className="mt-2 text-sm text-gray-400">{description}</p>
      </div>
      <span className="rounded-full border border-gp-primary/40 bg-gp-primary/10 px-3 py-1 text-xs font-medium text-gp-primary">
        Playbook
      </span>
    </div>
    <ul className="mt-4 space-y-2 text-sm text-gray-300">
      {highlights.map((item) => (
        <li key={item} className="flex items-start gap-2">
          <span className="mt-2 h-2 w-2 rounded-full bg-gp-primary" />
          <span className="text-gray-400">{item}</span>
        </li>
      ))}
    </ul>
  </article>
);

const CodeSnippet: React.FC<{ code: string; language?: string }> = ({ code, language = 'bash' }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (error) {
      console.error('Failed to copy snippet', error);
    }
  };

  return (
    <div className="rounded-2xl border border-gp-neutral-border bg-black/80">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-2 text-xs text-gray-400">
        <span className="uppercase tracking-[0.2em]">{language}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-2 py-1 text-xs font-medium text-white transition hover:border-gp-primary/50 hover:text-gp-primary"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto px-4 py-4 text-sm text-white/90">
        <code>{code}</code>
      </pre>
    </div>
  );
};

const docsContent: Record<string, { title: string; description?: string; content: React.ReactNode }> = {
  'getting-started': {
    title: 'Gatepoint Platform',
    description:
      'Gatepoint protects the tools your agents call with policy enforcement, human-in-the-loop approvals, and auditable signatures.',
    content: (
      <div className="space-y-8">
        <div className="grid gap-6 sm:grid-cols-2">
          {[
            {
              heading: 'Authenticate every tool call',
              copy: 'Issue Ed25519 credentials to agents and require signed invocations before any downstream tool executes.',
            },
            {
              heading: 'Enforce real-time policy',
              copy: 'Model risk thresholds, allowlists, and approval escalations without redeploying your agent runtime.',
            },
            {
              heading: 'Audit across teams',
              copy: 'Forward structured events into your SIEM and maintain reviewer decisions for compliance reviews.',
            },
            {
              heading: 'Integrate quickly',
              copy: 'Use the CLI to scaffold a secured gateway, attach your agent, and invite reviewers in under ten minutes.',
            },
          ].map((item) => (
            <article key={item.heading} className="rounded-2xl border border-gp-neutral-border bg-[#0f0f0f]/80 p-6">
              <h3 className="text-lg font-semibold text-white">{item.heading}</h3>
              <p className="mt-2 text-sm text-gray-400">{item.copy}</p>
            </article>
          ))}
        </div>
      </div>
    ),
  },
  installation: {
    title: 'Install the CLI',
    description: 'Create a Gatepoint workspace and provision credentials directly from your terminal.',
    content: (
      <div className="space-y-6">
        <p className="text-sm text-gray-300">
          The CLI authenticates with your admin token, scaffolds policy templates, and registers Ed25519 key material.
          Run it from any machine with Node.js 18+ installed.
        </p>
        <CodeSnippet
          language="bash"
          code={`npm install -g gatepoint-cli

# Or run without installing globally
npx gatepoint create-agent`}
        />
        <div className="space-y-3 text-sm text-gray-300">
          <StepItem title="Authenticate">
            Paste the one-time admin token from the dashboard. The CLI exchanges it for a tenant session and stores it
            securely.
          </StepItem>
          <StepItem title="Confirm workspace">
            Choose a directory for generated configs and whether to persist the Ed25519 private key to disk.
          </StepItem>
          <StepItem title="Review output">
            Inspect the summary table to confirm that the gateway endpoint, policy ID, and signing key were provisioned.
          </StepItem>
        </div>
      </div>
    ),
  },
  'quick-start': {
    title: 'Bootstrap in minutes',
    description: 'Use the guided wizard to connect an agent, sign tool calls, and ship a monitored workflow.',
    content: (
      <div className="space-y-6">
        <CodeSnippet
          language="bash"
          code={`$ npx gatepoint create-agent
? Workspace name              support-bot
? Directory                   ./support-bot
? Gateway base URL            https://gateway.gatepoint.run
? Authentication              Personal access token
? Store Ed25519 key locally   yes
✔ Workspace scaffolded and ready.`}
        />
        <div className="grid gap-6 md:grid-cols-2">
          <InfoCard
            title="Generated structure"
            items={[
              'Policy templates for allow, deny, and review pathways.',
              'A pre-configured approval dashboard for security reviewers.',
              'Ed25519 keypair stored locally with public key registered to your tenant.',
            ]}
          />
          <InfoCard
            title="Next steps"
            items={[
              'Deploy the gateway container or use the hosted endpoint.',
              'Point your agent runtime at the signed request endpoint.',
              'Invite reviewers so approvals appear in the workspace inbox.',
            ]}
          />
        </div>
      </div>
    ),
  },
  'partner-sdk': {
    title: 'Partner SDK integration',
    description: 'Register an agent and manage its signing keys with a lightweight TypeScript client.',
    content: (
      <div className="space-y-6">
        <p className="text-sm text-gray-300">
          Agents call tools through the gateway&apos;s MCP server at <span className="font-mono text-white">/mcp</span>,
          and the gateway runs each call itself. The SDK registers an agent, signs its requests and manages its keys.
          Configure it with the values shown in the dashboard under{' '}
          <span className="font-semibold text-white">Environment template</span>.
        </p>
        <CodeSnippet
          language="ts"
          code={`import { createGatepointAgent } from '@gatepoint/sdk';

const agent = createGatepointAgent({
  baseUrl: process.env.GATEPOINT_BASE_URL!,
  tenantId: process.env.TENANT_ID!,
  tenantApiKey: process.env.TENANT_API_KEY!,
  agentId: process.env.AGENT_ID!,
  agentPrivateKey: process.env.AGENT_PRIVATE_KEY_B64URL!,
});

// Registers the agent with your workspace (once) and issues a short-lived certificate.
await agent.ready();

const { keys } = await agent.getClient().listKeys();`}
        />
        <p className="text-xs text-gray-500">
          Store secrets (tenant key, agent key) outside of your repository. The SDK only reads from disk and never
          uploads private keys to Gatepoint.
        </p>
      </div>
    ),
  },
  'policy-management': {
    title: 'Policy management',
    description: 'Policies describe when to allow, deny, or require human approval before tools execute.',
    content: (
      <div className="space-y-6">
        <InfoCard
          title="Building policies"
          items={[
            'Compose match conditions with JSONPath filters against invocation payloads.',
            'Set default effects (allow, deny, require_approval) and override them with ordered rules.',
            'Attach reviewers to approval queues so the right person can unblock the request.',
          ]}
        />
        <CodeSnippet
          language="json"
          code={`{
  "policy_id": "support-guardrails",
  "default_effect": "require_approval",
  "rules": [
    {
      "effect": "allow",
      "match": [
        { "jsonpath": "$.payload.channel", "operator": "in", "values": ["#billing", "#support"] }
      ]
    },
    {
      "effect": "deny",
      "match": [
        { "jsonpath": "$.payload.attachments[*].type", "operator": "equals", "value": "file" }
      ],
      "reason": "File uploads disabled for this agent"
    }
  ]
}`}
        />
        <p className="text-xs text-gray-500">
          Use the <span className="font-semibold text-white">Modify with AI</span> button in the guardrail builder to
          generate new rules from natural language prompts. Every change is versioned and can be reviewed before
          publishing.
        </p>
      </div>
    ),
  },
  security: {
    title: 'Security posture',
    description: 'Gatepoint is designed for regulated environments where every tool call must be tracked.',
    content: (
      <div className="grid gap-6 md:grid-cols-2">
        <SecurityCard
          title="Signing"
          copy="All invocations require Ed25519 signatures. Reject unsigned requests or mismatched key IDs automatically."
        />
        <SecurityCard
          title="Approvals"
          copy="Route risky calls to human approvers. Every decision is stamped with reviewer identity and timestamp."
        />
        <SecurityCard
          title="Audit trail"
          copy="Mirror events to your SIEM with canonical JSON payloads. Maintain a full trace for regulatory exams."
        />
        <SecurityCard
          title="Isolation"
          copy="Agents run in isolated projects. Rotate keys, revoke access, or delete agents without downtime."
        />
      </div>
    ),
  },
  examples: {
    title: 'Implementation examples',
    description: 'Use these templates as a starting point for common governance scenarios.',
    content: (
      <div className="space-y-6">
        <ExampleCard
          title="Customer support agent"
          description="Escalate high-risk conversations to humans and prevent file uploads to internal channels."
          highlights={[
            'Allow replies in public Slack channels',
            'Require approvals for refunds over $500',
            'Deny attachment uploads',
          ]}
        />
        <ExampleCard
          title="Finance automation"
          description="Ensure spend controls and audit trails for procurement or payment workflows."
          highlights={[
            'Allow invoices for approved vendors only',
            'Require finance approval for payouts above thresholds',
            'Sync all actions to the ledger webhook',
          ]}
        />
        <ExampleCard
          title="Security reviews"
          description="Keep agents from modifying production infrastructure without human oversight."
          highlights={[
            'Check payloads for privileged cloud accounts',
            'Route infrastructure changes to the security queue',
            'Deny drift detection toggles during incidents',
          ]}
        />
      </div>
    ),
  },
  testing: {
    title: 'Testing guardrails',
    description: 'Author synthetic scenarios to confirm that your guardrails behave before you ship.',
    content: (
      <div className="space-y-6">
        <p className="text-sm text-gray-300">
          Use <span className="font-semibold text-white">Create Test Scenarios</span> in the dashboard to generate
          inputs that exercise both happy paths and failure paths. Each test records the decision, reviewer, and
          latency.
        </p>
        <InfoCard
          title="Best practices"
          items={[
            'Cover the default effect, each explicit rule, and at least one approval flow.',
            'Re-run tests whenever you modify policies or rotate agent credentials.',
            'Export CSV summaries to share with stakeholders during security reviews.',
          ]}
        />
      </div>
    ),
  },
  'api-reference': {
    title: 'API reference',
    description: 'Interact with Gatepoint programmatically through the REST API.',
    content: (
      <div className="space-y-6">
        <p className="text-sm text-gray-300">
          Authenticate requests with the tenant API key and the agent signing key. All requests must include the
          <code className="mx-1 font-mono text-xs text-white">X-Gatepoint-Signature</code> header generated by the SDK.
        </p>
        <CodeSnippet
          language="bash"
          code={`curl -X POST "$GATEPOINT_BASE_URL/v1/agents/$AGENT_ID/invoke" \
  -H "Content-Type: application/json" \
  -H "X-Gatepoint-Signature: $(gatepoint sign payload.json)" \
  -d '{
        "tool": "slack.postMessage",
        "payload": { "channel": "#support", "text": "Escalated to human reviewer." }
      }'`}
        />
        <p className="text-xs text-gray-500">
          See <span className="font-semibold text-white">/docs/api</span> in the workspace for schema definitions and
          full endpoint listings.
        </p>
      </div>
    ),
  },
};

const DocsPage = () => {
  const [activeSection, setActiveSection] = useState<string>('getting-started');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredNavigation = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return navigationItems;
    }

    return navigationItems
      .map((group) => {
        const items = group.items.filter(
          (item) => item.title.toLowerCase().includes(query) || group.category.toLowerCase().includes(query),
        );
        if (items.length === 0 && !group.category.toLowerCase().includes(query)) {
          return null;
        }
        return { ...group, items: items.length > 0 ? items : group.items };
      })
      .filter(Boolean) as typeof navigationItems;
  }, [searchQuery]);

  const content = docsContent[activeSection];

  return (
    <div className="min-h-screen bg-gp-background text-white">
      <Navbar />
      <div className="mx-auto flex max-w-7xl gap-10 px-6 py-12">
        <aside className="hidden w-72 shrink-0 lg:flex">
          <div className="sticky top-24 flex h-[calc(100vh-6rem)] flex-col rounded-2xl border border-gp-neutral-border bg-[#0f0f0f]/85 p-6">
            <div className="mb-4 flex items-center gap-2 rounded-xl border border-gp-neutral-border bg-[#161616] px-3 py-2 text-sm text-gray-400">
              <Search className="h-4 w-4" />
              <input
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search docs"
                className="w-full border-none bg-transparent text-sm text-white placeholder-gray-500 focus:outline-none"
              />
            </div>
            <nav className="flex-1 overflow-y-auto pb-4">
              <ul className="space-y-6 text-sm">
                {filteredNavigation.map((group) => (
                  <li key={group.category}>
                    <p className="px-2 text-xs uppercase tracking-[0.25em] text-gray-500">{group.category}</p>
                    <ul className="mt-3 space-y-1">
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const isActive = item.id === activeSection;
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              onClick={() => setActiveSection(item.id)}
                              className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${
                                isActive
                                  ? 'bg-gp-primary/15 text-white shadow-[0_20px_45px_-25px_rgba(58,140,255,0.6)]'
                                  : 'text-gray-400 hover:bg-[#141414] hover:text-white'
                              }`}
                            >
                              <Icon className="h-4 w-4" />
                              <span className="text-sm font-medium">{item.title}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
        </aside>

        <main className="flex-1">
          <div className="rounded-3xl border border-gp-neutral-border bg-[#0f0f0f]/85 p-8 shadow-[0_35px_90px_-60px_rgba(0,0,0,0.75)]">
            <h1 className="text-3xl font-semibold text-white">{content.title}</h1>
            {content.description ? <p className="mt-3 text-sm text-gray-400">{content.description}</p> : null}
            <div className="mt-8 space-y-10">{content.content}</div>
          </div>
        </main>
      </div>
    </div>
  );
};

export default DocsPage;
