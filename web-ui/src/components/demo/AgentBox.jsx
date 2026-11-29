import { Code } from 'lucide-react';

const AgentBox = () => {
  return (
    <div className="w-56 rounded-2xl border border-gp-neutral-border bg-gp-surface/80 p-5 text-center shadow-[0_25px_60px_-30px_rgba(0,0,0,0.65)]">
      <div className="mb-2 text-xs uppercase tracking-[0.3em] text-white/60">Your assistant</div>
      <div className="mb-4 text-lg font-semibold text-white">Claude or ChatGPT</div>
      <div className="flex items-center justify-center rounded-2xl border border-white/10 bg-black/70 p-6">
        <Code className="h-12 w-12 text-white/70" />
      </div>
    </div>
  );
};

export default AgentBox;
