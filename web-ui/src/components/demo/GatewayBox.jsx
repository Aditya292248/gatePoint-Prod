const GatewayBox = ({ activeDemo, demoStates }) => {
  return (
    <div className="w-full rounded-2xl border border-gp-neutral-border bg-gp-surface/80 p-6 text-center shadow-[0_25px_70px_-35px_rgba(0,0,0,0.8)] lg:w-80">
      <div className="mb-2 text-xs uppercase tracking-[0.3em] text-white/60">Gatepoint</div>
      <div className="mb-5 text-xl font-semibold text-white">Gateway orchestrator</div>
      <div className="mb-5 grid grid-cols-2 gap-2">
        <div className="rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-center text-xs font-semibold text-white/80">
          Auth
        </div>
        <div className="rounded-xl border border-white/10 px-3 py-2 text-center text-xs font-semibold text-white/60">
          Policy
        </div>
        <div className="rounded-xl border border-white/10 px-3 py-2 text-center text-xs font-semibold text-white/60">
          Approvals
        </div>
        <div className="rounded-xl border border-white/10 px-3 py-2 text-center text-xs font-semibold text-white/60">
          Audit
        </div>
      </div>
      <div
        className={`${demoStates[activeDemo].bgColor} border ${activeDemo === 'allow' ? 'border-emerald-400/40' : activeDemo === 'deny' ? 'border-rose-500/40' : 'border-amber-400/40'} rounded-xl p-4 text-left transition-colors`}
      >
        <div className={`font-semibold text-sm ${demoStates[activeDemo].color}`}>{demoStates[activeDemo].message}</div>
        <div className="mt-2 text-xs text-gray-400">{demoStates[activeDemo].detail}</div>
      </div>
    </div>
  );
};

export default GatewayBox;
