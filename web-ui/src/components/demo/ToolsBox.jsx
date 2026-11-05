import AppIcon from '../ui/AppIcon';

const ToolsBox = () => {
  const apps = ['gmail', 'slack', 'notion', 'salesforce', 'google-drive', 'jira'];

  return (
    <div className="w-56 rounded-2xl border border-gp-neutral-border bg-gp-surface/80 p-5 text-center shadow-[0_25px_60px_-30px_rgba(0,0,0,0.65)]">
      <div className="mb-2 text-xs uppercase tracking-[0.3em] text-white/60">Connected</div>
      <div className="mb-4 text-lg font-semibold text-white">Trusted Tools</div>
      <div className="grid grid-cols-3 gap-2">
        {apps.map((app) => (
          <div
            key={app}
            className="flex h-12 items-center justify-center rounded-xl border border-white/10 bg-black/70"
          >
            <AppIcon appName={app} />
          </div>
        ))}
      </div>
    </div>
  );
};

export default ToolsBox;
