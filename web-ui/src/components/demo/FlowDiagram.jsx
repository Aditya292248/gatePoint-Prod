import { ArrowRight } from 'lucide-react';
import AgentBox from './AgentBox';
import GatewayBox from './GatewayBox';
import ToolsBox from './ToolsBox';

const FlowDiagram = ({ activeDemo, demoStates }) => {
  return (
    <div className="rounded-3xl border border-gp-neutral-border bg-gp-surface/80 p-8 shadow-[0_30px_80px_-40px_rgba(0,0,0,0.7)]">
      <div className="relative flex flex-col items-center justify-center gap-8 lg:flex-row lg:gap-0">
        {/* Agent Box */}
        <AgentBox />

        {/* Static Arrow 1 */}
        <div className="flex items-center justify-center px-6 text-white/40">
          <ArrowRight className="h-10 w-10" />
        </div>

        {/* Gateway Box */}
        <GatewayBox activeDemo={activeDemo} demoStates={demoStates} />

        {/* Static Arrow 2 - Color changes */}
        <div className="flex items-center justify-center px-6">
          <ArrowRight className={`w-10 h-10 ${demoStates[activeDemo].color} opacity-70`} />
        </div>

        {/* Tools Box */}
        <ToolsBox />
      </div>

      {/* The decision for the picked scenario: an illustration, not a live response */}
      <section
        aria-label="Example decision"
        className="mt-8 rounded-2xl border border-gp-neutral-border bg-black/70 p-5"
      >
        <div className="mb-3 text-xs uppercase tracking-[0.3em] text-white/60">Example decision</div>
        <pre className="whitespace-pre-wrap text-xs sm:text-sm font-mono text-white/80">
          {JSON.stringify(
            {
              action: demoStates[activeDemo].action,
              decision: activeDemo,
              result: demoStates[activeDemo].detail,
            },
            null,
            2,
          )}
        </pre>
      </section>
    </div>
  );
};

export default FlowDiagram;
