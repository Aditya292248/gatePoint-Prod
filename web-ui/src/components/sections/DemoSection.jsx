import { useState } from 'react';
import { demoStates } from '../../constants/demoStates';
import DemoStateButton from '../ui/DemoStateButton';
import FlowDiagram from '../demo/FlowDiagram';

const DemoSection = ({ isVisible }) => {
  const [activeDemo, setActiveDemo] = useState('allow');

  return (
    <section 
      id="demo" 
      className={`py-24 px-4 scroll-mt-20 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-16">
          <h2 className="text-4xl font-bold mb-4">See It In Action</h2>
        </div>
        <div className="grid md:grid-cols-3 gap-4 mb-8">
          {Object.entries(demoStates).map(([key, state]) => (
            <DemoStateButton
              key={key}
              state={state}
              isActive={activeDemo === key}
              onClick={() => setActiveDemo(key)}
            />
          ))}
        </div>

        {/* Animated Flow Diagram */}
        <FlowDiagram activeDemo={activeDemo} demoStates={demoStates} />
      </div>
    </section>
  );
};

export default DemoSection;
