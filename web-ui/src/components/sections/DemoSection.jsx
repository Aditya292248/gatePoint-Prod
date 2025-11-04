import { useState } from 'react';
import { demoStates } from '../../constants/demoStates';
import DemoStateButton from '../ui/DemoStateButton';
import FlowDiagram from '../demo/FlowDiagram';

const DemoSection = ({ isVisible }) => {
  const [activeDemo, setActiveDemo] = useState('allow');

  return (
    <section
      id="demo"
      className={`py-28 px-4 scroll-mt-20 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-16">
          <span className="inline-flex items-center rounded-full border border-gp-primary/30 bg-[#0e0e0e]/90 px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.3em] text-gp-primary mb-4">
            realtime simulator
          </span>
          <h2 className="text-4xl md:text-5xl font-semibold text-white mb-4">Watch Gatepoint govern every call in real time</h2>
          <p className="text-gray-400 max-w-3xl mx-auto">
            Toggle scenarios to see how Gatepoint authenticates the agent, evaluates policies, and routes approvals before your tools execute.
          </p>
        </div>
        <div className="grid md:grid-cols-3 gap-3 mb-10">
          {Object.entries(demoStates).map(([key, state]) => (
            <DemoStateButton
              key={key}
              state={state}
              isActive={activeDemo === key}
              onClick={() => setActiveDemo(key)}
            />
          ))}
        </div>

        <FlowDiagram activeDemo={activeDemo} demoStates={demoStates} />

        <div className="mt-14 flex flex-col items-center gap-3">
          <p className="text-sm uppercase tracking-[0.25em] text-gray-500">get started</p>
          <code className="rounded-full border border-gp-primary/40 bg-[#0e0e0e]/90 px-5 py-2 text-sm text-gp-primary">
            npx gatepoint create-agent
          </code>
        </div>
      </div>
    </section>
  );
};

export default DemoSection;
