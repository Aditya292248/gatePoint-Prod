import AppIcon from '../ui/AppIcon';

// Gmail is the only connector Gatepoint ships; add a tool here only once its connector exists.
const TOOLS = [{ id: 'gmail', name: 'Gmail' }];

const ToolsBox = () => {
  return (
    <div className="w-56 rounded-2xl border border-gp-neutral-border bg-gp-surface/80 p-5 text-center shadow-[0_25px_60px_-30px_rgba(0,0,0,0.65)]">
      <div className="mb-2 text-xs uppercase tracking-[0.3em] text-white/60">Connected</div>
      <div className="mb-4 text-lg font-semibold text-white">Your tools</div>
      <ul aria-label="Connected tools" className="space-y-2">
        {TOOLS.map((tool) => (
          <li
            key={tool.id}
            className="flex h-12 items-center justify-center gap-3 rounded-xl border border-white/10 bg-black/70 text-sm font-semibold text-white"
          >
            <AppIcon appName={tool.id} />
            {tool.name}
          </li>
        ))}
      </ul>
    </div>
  );
};

export default ToolsBox;
