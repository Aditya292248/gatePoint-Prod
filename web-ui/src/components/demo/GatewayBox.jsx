const GatewayBox = ({ activeDemo, demoStates }) => {
  return (
    <div className="w-full lg:w-80 rounded-2xl border border-gp-primary/35 bg-[#0e0e0e]/90 p-6 text-center shadow-[0_25px_70px_-35px_rgba(0,0,0,0.8)]">
      <div className="text-xs uppercase tracking-[0.3em] text-gp-primary/80 mb-2">Gatepoint</div>
      <div className="text-xl font-semibold text-white mb-5">Gateway orchestrator</div>
      <div className="grid grid-cols-2 gap-2 mb-5">
        <div className="rounded-xl border border-gp-primary/40 bg-gp-primary/15 px-3 py-2 text-center text-xs font-semibold text-gp-primary">Auth</div>
        <div className="rounded-xl border border-gp-muted/70 px-3 py-2 text-center text-xs font-semibold text-gray-300">Policy</div>
        <div className="rounded-xl border border-gp-muted/70 px-3 py-2 text-center text-xs font-semibold text-gray-300">Approvals</div>
        <div className="rounded-xl border border-gp-muted/70 px-3 py-2 text-center text-xs font-semibold text-gray-300">Audit</div>
      </div>
      <div className={`${demoStates[activeDemo].bgColor} border ${activeDemo === 'allow' ? 'border-emerald-400/40' : activeDemo === 'deny' ? 'border-rose-500/40' : 'border-amber-400/40'} rounded-xl p-4 text-left`}>
        <div className={`font-semibold text-sm ${demoStates[activeDemo].color}`}>{demoStates[activeDemo].message}</div>
        <div className="mt-2 text-xs text-gray-400">{demoStates[activeDemo].detail}</div>
      </div>
    </div>
  );
};

export default GatewayBox;
