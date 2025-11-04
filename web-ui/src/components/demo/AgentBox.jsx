import { Code } from 'lucide-react';

const AgentBox = () => {
  return (
    <div className="w-56 rounded-2xl border border-gp-muted/70 bg-[#0e0e0e]/90 p-5 text-center shadow-[0_25px_60px_-30px_rgba(0,0,0,0.65)]">
      <div className="text-xs uppercase tracking-[0.3em] text-gray-500 mb-2">Agent</div>
      <div className="text-lg font-semibold text-white mb-4">Policy-Aware Bot</div>
      <div className="rounded-2xl bg-gradient-to-br from-gp-primary/40 via-transparent to-gp-primary/10 p-6 flex items-center justify-center border border-gp-primary/30">
        <Code className="w-12 h-12 text-gp-primary" />
      </div>
    </div>
  );
};

export default AgentBox;
