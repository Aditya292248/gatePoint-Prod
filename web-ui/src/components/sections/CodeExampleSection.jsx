const CodeExampleSection = ({ isVisible }) => {
  return (
    <section
      id="code"
      className={`py-28 px-4 scroll-mt-20 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-14">
          <span className="inline-flex items-center rounded-full border border-gp-muted bg-gp-surface/70 px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.35em] text-gp-highlight/80 mb-4">
            three-step rollout
          </span>
          <h2 className="text-4xl md:text-5xl font-semibold text-white mb-4">Ship a secured agent without slowing down delivery</h2>
          <p className="text-base sm:text-lg text-gray-400 max-w-3xl mx-auto">
            Initialize the Gatepoint SDK, register your policy-aware agent, and call your first tool invocation while Gatepoint handles cryptography, auditing, and approvals.
          </p>
        </div>
        <div className="relative rounded-3xl border border-gp-muted/80 bg-gradient-to-br from-gp-surface/90 via-gp-surface to-gp-background/60 p-[1px] shadow-[0_40px_120px_-40px_rgba(0,0,0,0.65)]">
          <div className="rounded-[calc(1.5rem-1px)] bg-gp-surface/95">
            <div className="flex items-center gap-2 px-6 py-4 border-b border-gp-muted/60">
              <div className="flex gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-gp-primary/80" />
                <span className="h-2.5 w-2.5 rounded-full bg-gp-highlight/70" />
                <span className="h-2.5 w-2.5 rounded-full bg-gp-muted" />
              </div>
              <span className="ml-4 text-xs uppercase tracking-[0.3em] text-gray-500">gateway.ts</span>
            </div>
            <pre className="p-8 text-sm sm:text-base font-mono leading-relaxed text-gp-highlight/90 overflow-x-auto">
{`import { GatepointAgent } from 'gatepoint';

const agent = new GatepointAgent({
  baseUrl: 'https://api.gatepoint.io',
  tenantId: 'gatepoint-tenant',
  agentId: 'status-bot',
  tenantApiKey: process.env.GATEPOINT_TENANT_API_KEY!,
  agentPrivateKey: process.env.GATEPOINT_AGENT_PRIVATE_KEY!
});

await agent.ready();

const result = await agent.invokeTool('web_search', {
  query: 'status update for ACME incident #1424'
});

console.log(result);`}
            </pre>
          </div>
        </div>
      </div>
    </section>
  );
};

export default CodeExampleSection;
