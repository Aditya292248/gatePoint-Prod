import { ArrowRight, FileText, Lock } from 'lucide-react';
import { Link } from 'react-router-dom';
import { demoStates } from '../../constants/demoStates';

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
              Open-source MCP gateway
            </div>
            <div>
              <h1 className="text-4xl font-semibold leading-tight text-white sm:text-5xl md:text-6xl">
                Protect every agent call with <span className="text-gp-primary">Gatepoint</span>
              </h1>
              <p className="mt-6 max-w-2xl text-base sm:text-lg text-gray-300">
                Gatepoint sits between Claude or ChatGPT and your Gmail. It keeps your Google credentials away from the
                agent, checks each tool call against your Allow, Ask me and Block rules, holds the ones you want to see
                for your approval, and records every decision in a tamper-evident log.
              </p>
            </div>
            <div className="flex flex-col gap-4 sm:flex-row">
              <Link
                to="/connect"
                className="group inline-flex items-center justify-center gap-2 rounded-full bg-gp-primary px-8 py-4 text-base font-semibold text-white shadow-[0_22px_45px_-20px_rgba(58,140,255,0.65)] transition-transform hover:-translate-y-0.5 hover:bg-[#5da0ff]"
              >
                Connect Claude or ChatGPT
                <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" />
              </Link>
              <Link
                to="/docs"
                className="inline-flex items-center justify-center gap-2 rounded-full border border-white/20 bg-white/5 px-8 py-4 text-base font-semibold text-white transition-colors hover:border-white/30 hover:bg-white/10"
              >
                <FileText className="h-5 w-5 text-white/70" />
                Explore the docs
              </Link>
            </div>
          </div>
          <div className="relative">
            <div className="relative rounded-[28px] border border-gp-neutral-border bg-gp-surface/90 p-8 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.75)]">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs uppercase tracking-[0.3em] text-white/60">Example decisions</p>
                  <p className="mt-2 text-lg font-semibold text-white">What your rules can say</p>
                </div>
              </div>
              <div className="mt-8 space-y-4">
                {Object.entries(demoStates).map(([key, { label, message, detail, color, border, bgColor }]) => (
                  <div key={key} className={`rounded-2xl border ${border} ${bgColor} p-5 transition-all duration-500`}>
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-white/70">
                      <span
                        className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-white/10 px-3 py-1 text-[10px] tracking-[0.3em] ${color}`}
                      >
                        {label}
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
