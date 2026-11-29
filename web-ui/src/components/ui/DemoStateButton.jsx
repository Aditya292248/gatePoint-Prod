const DemoStateButton = ({ state, isActive, onClick }) => {
  return (
    <button
      type="button"
      aria-pressed={isActive}
      onClick={onClick}
      className={`rounded-2xl border px-5 py-4 text-left transition-all ${
        isActive
          ? 'border-gp-primary/70 bg-gp-primary/10 text-white shadow-gp-glow'
          : 'border-gp-neutral-border bg-gp-surface/60 text-white/70 hover:border-gp-primary/40 hover:bg-gp-surface'
      }`}
    >
      <span className="block text-xs uppercase tracking-[0.3em] text-white/60">{state.label}</span>
      <span className="mt-1 block text-lg font-semibold text-white">{state.status}</span>
      <span className="mt-2 block text-sm text-white/60">{state.detail}</span>
    </button>
  );
};

export default DemoStateButton;
