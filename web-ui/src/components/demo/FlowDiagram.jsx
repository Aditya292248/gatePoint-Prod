import { ArrowRight } from 'lucide-react';
import AgentBox from './AgentBox';
import GatewayBox from './GatewayBox';
import ToolsBox from './ToolsBox';

const FlowDiagram = ({ activeDemo, demoStates }) => {
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl p-8">
      <div className="flex items-center justify-center gap-0 relative">
        {/* Agent Box */}
        <AgentBox />

        {/* Static Arrow 1 */}
        <div className="flex items-center justify-center px-6">
          <ArrowRight className="w-10 h-10 text-purple-500/40" />
        </div>

        {/* Gateway Box */}
        <GatewayBox activeDemo={activeDemo} demoStates={demoStates} />

        {/* Static Arrow 2 - Color changes */}
        <div className="flex items-center justify-center px-6">
          <ArrowRight className={`w-10 h-10 ${demoStates[activeDemo].color} opacity-40`} />
        </div>

        {/* Tools Box */}
        <ToolsBox />
      </div>

      {/* JSON Response */}
      <div className="mt-6 bg-gray-950 border border-gray-800 rounded-lg p-4">
        <div className="text-sm text-gray-500 mb-2">Gateway Response</div>
        <pre className="text-xs font-mono text-green-400">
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
