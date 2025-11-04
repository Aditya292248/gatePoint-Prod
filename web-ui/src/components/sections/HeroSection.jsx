import { Lock, ArrowRight, FileText } from 'lucide-react';

const HeroSection = ({ isVisible }) => {
  return (
    <section
      id="hero"
      className={`relative overflow-hidden scroll-mt-20 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="absolute inset-0">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(58,140,255,0.2),transparent_55%)]" />
        <div className="absolute inset-0 bg-[linear-gradient(160deg,rgba(58,140,255,0.12),transparent_35%),linear-gradient(20deg,rgba(108,229,232,0.08),transparent_45%)]" />
      </div>
      <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-32">
        <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-gp-primary/30 bg-gp-surface/80 backdrop-blur-sm text-gp-highlight/90 text-sm font-medium mb-10">
          <Lock className="w-4 h-4" />
          Gatepoint ships with Ed25519-secured agents
        </div>
        <h1 className="text-4xl sm:text-6xl md:text-7xl font-semibold leading-tight tracking-tight text-white mb-6">
          Gatepoint is how teams ship trusted AI gateways
        </h1>
        <p className="text-lg sm:text-xl text-gray-300 max-w-2xl mx-auto md:mx-0 mb-12 leading-relaxed">
          Authenticate every invocation, apply enforceable policies, and keep humans in the loop—without slowing down your agents. Gatepoint wraps your AI workflows in production-grade security from day one.
        </p>
        <div className="flex flex-col sm:flex-row gap-4">
          <button className="group inline-flex items-center justify-center gap-2 rounded-full bg-gp-primary px-8 py-4 text-lg font-semibold text-white shadow-gp-glow transition-all hover:-translate-y-0.5 hover:bg-gp-primary/90">
            Launch the Gateway <ArrowRight className="w-5 h-5 transition-transform group-hover:translate-x-1" />
          </button>
          <button className="inline-flex items-center justify-center gap-2 rounded-full border border-gp-muted bg-gp-surface/90 px-8 py-4 text-lg font-semibold text-white transition-all hover:border-gp-primary/60 hover:shadow-gp-border">
            <FileText className="w-5 h-5 text-gp-highlight" />
            Explore the Docs
          </button>
        </div>
      </div>
    </section>
  );
};

export default HeroSection;
