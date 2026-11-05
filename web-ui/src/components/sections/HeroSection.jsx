import { ArrowRight, FileText, Lock, ShieldCheck, Zap } from 'lucide-react';

const HeroSection = ({ isVisible }) => {
  return (
    <section
      id="hero"
      className={`relative scroll-mt-24 transition-all duration-700 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="mx-auto flex min-h-screen max-w-7xl items-center px-4 py-24 sm:px-6 lg:px-8">
        <div className="grid w-full items-start gap-16 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="space-y-10">
            <div className="inline-flex items-center gap-2 rounded-full bg-white/5 px-4 py-2 text-xs font-semibold uppercase tracking-[0.3em] text-white/70">
              <Lock className="h-4 w-4 text-white/70" />
              Hosted agent trust layer
            </div>
            <div>
              <h1 className="text-4xl font-semibold leading-tight text-white sm:text-5xl md:text-6xl">
                Protect every agent call with <span className="text-gp-primary">Gatepoint</span>
              </h1>
              <p className="mt-6 max-w-2xl text-base sm:text-lg text-gray-300">
                Gatepoint is the hosted gateway your agents rely on to reach sensitive tools. Sign invocations with
                Ed25519, enforce policy decisions in real time, and route reviews to the right humans automatically.
              </p>
            </div>
            <div className="flex flex-col gap-4 sm:flex-row">
              <button className="group inline-flex items-center justify-center gap-2 rounded-full bg-gp-primary px-8 py-4 text-base font-semibold text-white shadow-[0_22px_45px_-20px_rgba(58,140,255,0.65)] transition-transform hover:-translate-y-0.5 hover:bg-[#5da0ff]">
                Run the Gatepoint CLI
                <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" />
              </button>
              <button className="inline-flex items-center justify-center gap-2 rounded-full border border-white/20 bg-white/5 px-8 py-4 text-base font-semibold text-white transition-colors hover:border-white/30 hover:bg-white/10">
                <FileText className="h-5 w-5 text-white/70" />
                Explore the docs
              </button>
            </div>
            <div className="grid gap-6 sm:grid-cols-3">
              {[
                { icon: ShieldCheck, label: 'Policy outcomes', value: '99.4% automated' },
                { icon: Zap, label: 'Decision latency', value: '5 ms median' },
                { icon: ArrowRight, label: 'Integrations shipped', value: '12 in production' },
              ].map(({ icon: Icon, label, value }) => (
                <div
                  key={label}
                  className={`rounded-2xl border border-gp-neutral-border bg-gp-surface/80 px-5 py-4 transition duration-500 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
                >
                  <div className="flex items-center gap-2 text-xs uppercase tracking-[0.25em] text-white/60">
                    <Icon className="h-4 w-4 text-white/60" />
                    {label}
                  </div>
                  <div className="mt-3 text-lg font-semibold text-white">{value}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="relative">
            <div className="relative rounded-[28px] border border-gp-neutral-border bg-gp-surface/90 p-8 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.75)]">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs uppercase tracking-[0.3em] text-white/60">Realtime policy feed</p>
                  <p className="mt-2 text-lg font-semibold text-white">gateway.gatepoint.io</p>
                </div>
                <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
                  Live
                </span>
              </div>
              <div className="mt-8 space-y-4">
                {[
                  {
                    badge: 'ALLOW',
                    message: 'Policy evaluated: ALLOW',
                    detail: 'Agent authenticated, policy permits email to @company.com',
                    color: 'text-emerald-400',
                    border: 'border-emerald-400/40',
                    bg: 'bg-emerald-500/10',
                  },
                  {
                    badge: 'DENY',
                    message: 'Policy evaluated: DENY',
                    detail: 'External domain not in allowlist',
                    color: 'text-rose-400',
                    border: 'border-rose-500/40',
                    bg: 'bg-rose-500/10',
                  },
                  {
                    badge: 'REVIEW',
                    message: 'Requires human approval',
                    detail: 'High-risk operation flagged for review',
                    color: 'text-amber-300',
                    border: 'border-amber-400/40',
                    bg: 'bg-amber-500/10',
                  },
                ].map(({ badge, message, detail, color, border, bg }) => (
                  <div key={badge} className={`rounded-2xl border ${border} ${bg} p-5 transition-all duration-500`}>
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-white/70">
                      <span
                        className={`inline-flex items-center gap-2 rounded-full border border-white/10 px-3 py-1 text-[10px] tracking-[0.3em] ${color}`}
                      >
                        {badge}
                      </span>
                      <span className={color}>{message}</span>
                    </div>
                    <p className="mt-3 text-sm text-gray-300">{detail}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default HeroSection;
