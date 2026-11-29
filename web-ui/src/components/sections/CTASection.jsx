import { ArrowRight, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';

const CTASection = ({ isVisible }) => {
  return (
    <section
      id="cta"
      className={`relative overflow-hidden px-4 py-24 transition-all duration-700 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="relative mx-auto flex max-w-5xl flex-col items-center text-center rounded-[36px] border border-gp-neutral-border bg-gp-surface/90 px-10 py-20 shadow-[0_45px_120px_-55px_rgba(0,0,0,0.85)]">
        <div className="inline-flex items-center gap-3 rounded-full bg-white/5 px-5 py-2 text-sm font-medium text-white/70">
          <span className="inline-flex h-2.5 w-2.5 rounded-full bg-gp-primary" />
          Works with Claude, ChatGPT and other MCP clients
        </div>

        <h2 className="mt-8 text-4xl md:text-5xl font-semibold leading-tight text-white">
          Ready to put Gatepoint in front of your agents?
        </h2>
        <p className="mt-6 max-w-2xl text-lg text-white/70">
          Add one link to your AI assistant. Gatepoint runs its Gmail actions under your rules, asks you before anything
          leaves, and keeps a tamper-evident record of every decision.
        </p>

        <div className="mt-12 flex flex-col gap-4 sm:flex-row">
          <Link
            to="/connect"
            className="group inline-flex items-center justify-center gap-2 rounded-full bg-gp-primary px-10 py-4 text-lg font-semibold text-white shadow-[0_28px_70px_-40px_rgba(58,140,255,0.75)] transition-transform hover:-translate-y-0.5 hover:bg-[#5da0ff]"
          >
            Connect Claude or ChatGPT
            <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" />
          </Link>
          <Link
            to="/docs"
            className="inline-flex items-center justify-center gap-2 rounded-full border border-white/20 bg-white/5 px-10 py-4 text-lg font-semibold text-white transition-colors hover:border-white/30 hover:bg-white/10"
          >
            <FileText className="h-5 w-5 text-white/70" />
            Explore the docs
          </Link>
        </div>
      </div>
    </section>
  );
};

export default CTASection;
