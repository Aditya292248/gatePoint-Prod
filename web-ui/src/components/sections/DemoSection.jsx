import { useState } from 'react';
import { Link } from 'react-router-dom';
import { demoStates } from '../../constants/demoStates';
import DemoStateButton from '../ui/DemoStateButton';
import FlowDiagram from '../demo/FlowDiagram';

const DemoSection = ({ isVisible }) => {
  const [activeDemo, setActiveDemo] = useState('allow');

  return (
    <section
      id="demo"
      className={`px-4 py-24 scroll-mt-24 transition-all duration-700 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="mx-auto flex max-w-6xl flex-col justify-center">
        <div className="mb-16 text-center">
          <span className="mb-4 inline-flex items-center gap-2 rounded-full bg-white/5 px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.3em] text-white/70">
            How it works
          </span>
          <h2 className="mb-4 text-4xl md:text-5xl font-semibold text-white">See what happens to each tool call</h2>
          <p className="mx-auto max-w-3xl text-base sm:text-lg text-white/70">
            Pick a rule to see how Gatepoint answers when your assistant calls a Gmail action. The gateway signs the
            agent in, checks your rules, and only then runs the call with your credentials.
          </p>
        </div>
        <div className="mb-10 grid gap-3 md:grid-cols-3">
          {Object.entries(demoStates).map(([key, state]) => (
            <DemoStateButton key={key} state={state} isActive={activeDemo === key} onClick={() => setActiveDemo(key)} />
          ))}
        </div>

        <FlowDiagram activeDemo={activeDemo} demoStates={demoStates} />

        <div className="mt-14 flex flex-col items-center gap-3">
          <p className="text-sm uppercase tracking-[0.25em] text-white/60">get started</p>
          <Link
            to="/connect"
            className="rounded-full border border-gp-primary/60 bg-gp-primary/10 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-gp-primary/20"
          >
            Add your Gatepoint link to Claude or ChatGPT
          </Link>
        </div>
      </div>
    </section>
  );
};

export default DemoSection;
