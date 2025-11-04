const DemoStateButton = ({ 
  state, 
  isActive, 
  onClick 
}) => {
  return (
    <button
      onClick={onClick}
      className={`rounded-2xl border px-5 py-4 text-left transition-all ${
        isActive
          ? 'border-gp-primary/70 bg-gp-primary/10 text-white shadow-gp-glow'
          : 'border-gp-muted bg-gp-surface/60 text-gray-300 hover:border-gp-primary/40 hover:bg-gp-surface'
      }`}
    >
      <span className="block text-xs uppercase tracking-[0.3em] text-gray-500">{state.label}</span>
      <span className="mt-1 block text-lg font-semibold capitalize">{state.status}</span>
      <span className="mt-2 block text-sm text-gray-400">{state.detail}</span>
    </button>
  );
};

export default DemoStateButton;
