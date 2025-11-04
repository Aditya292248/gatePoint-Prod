import { Github, ArrowRight, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';

const CTASection = ({ isVisible }) => {
  return (
    <section
      id="cta"
      className={`relative overflow-hidden py-32 px-4 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(58,140,255,0.25),transparent_55%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_bottom_right,rgba(108,229,232,0.18),transparent_55%)]" />

      <div className="relative mx-auto flex max-w-5xl flex-col items-center text-center rounded-[40px] border border-gp-primary/30 bg-gp-surface/80 px-8 py-20 shadow-gp-glow">
        <div className="inline-flex items-center gap-3 rounded-full border border-gp-primary/30 bg-gp-background/70 px-5 py-2 text-sm font-medium text-gp-highlight/90">
          <span className="relative flex h-2.5 w-2.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-gp-highlight opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-gp-primary" />
          </span>
          Open source &amp; self-hostable
        </div>

        <h2 className="mt-8 text-4xl md:text-5xl font-semibold text-white leading-tight">
          Ready to put Gatepoint in front of your agents?
        </h2>
        <p className="mt-6 max-w-2xl text-lg text-gray-300">
          Join teams who deploy Gatepoint to authenticate every call, enforce guardrails, and prove compliance to stakeholders.
        </p>

        <div className="mt-12 flex flex-col gap-4 sm:flex-row">
          <button className="group inline-flex items-center justify-center gap-2 rounded-full bg-gp-primary px-10 py-4 text-lg font-semibold text-white shadow-gp-glow transition-all hover:-translate-y-0.5 hover:bg-gp-primary/90">
            <Github className="h-5 w-5" />
            View on GitHub
            <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" />
          </button>
          <Link
            to="/docs"
            className="inline-flex items-center justify-center gap-2 rounded-full border border-gp-muted bg-gp-background/70 px-10 py-4 text-lg font-semibold text-white transition-all hover:border-gp-primary/50 hover:shadow-gp-border"
          >
            <FileText className="h-5 w-5 text-gp-highlight" />
            Explore the docs
          </Link>
        </div>

        <div className="mt-14 grid w-full gap-6 border-t border-gp-muted/60 pt-8 text-left sm:grid-cols-3">
          <div>
            <div className="text-sm uppercase tracking-[0.25em] text-gray-500">Latency</div>
            <div className="mt-2 text-3xl font-semibold text-white">5ms</div>
            <p className="mt-1 text-sm text-gray-400">Average decision latency per request</p>
          </div>
          <div>
            <div className="text-sm uppercase tracking-[0.25em] text-gray-500">Availability</div>
            <div className="mt-2 text-3xl font-semibold text-white">99.99%</div>
            <p className="mt-1 text-sm text-gray-400">Managed clusters across 3 regions</p>
          </div>
          <div>
            <div className="text-sm uppercase tracking-[0.25em] text-gray-500">Time to deploy</div>
            <div className="mt-2 text-3xl font-semibold text-white">5 min</div>
            <p className="mt-1 text-sm text-gray-400">From install to first approved tool call</p>
          </div>
        </div>
      </div>
    </section>
  );
};

export default CTASection;
