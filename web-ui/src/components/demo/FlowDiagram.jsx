import { ArrowRight } from 'lucide-react';
import AgentBox from './AgentBox';
import GatewayBox from './GatewayBox';
import ToolsBox from './ToolsBox';

const FlowDiagram = ({ activeDemo, demoStates }) => {
  return (
    <div className="rounded-3xl border border-gp-muted/80 bg-gp-surface/70 p-8 backdrop-blur">
      <div className="flex flex-col lg:flex-row items-center justify-center gap-8 lg:gap-0 relative">
        {/* Agent Box */}
        <AgentBox />

        {/* Static Arrow 1 */}
        <div className="flex items-center justify-center px-6 text-gp-muted">
          <ArrowRight className="w-10 h-10 text-gp-primary/60" />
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

      {/* JSON Response */}
      <div className="mt-8 rounded-2xl border border-gp-muted bg-gp-surface/80 p-5">
        <div className="text-xs uppercase tracking-[0.3em] text-gray-500 mb-3">Gateway Response</div>
        <pre className="text-xs sm:text-sm font-mono text-gp-highlight/90">
          {JSON.stringify({
            status: demoStates[activeDemo].status,
            timestamp: new Date().toISOString(),
            policy_decision: demoStates[activeDemo].message
          }, null, 2)}
        </pre>
      </div>
    </div>
  );
};

export default FlowDiagram;
