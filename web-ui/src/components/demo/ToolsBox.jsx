import AppIcon from '../ui/AppIcon';

const ToolsBox = () => {
  const apps = ['gmail', 'slack', 'notion', 'salesforce', 'google-drive', 'jira'];

  return (
    <div className="w-56 rounded-2xl border border-gp-muted bg-gp-surface/80 p-5 text-center shadow-[0_25px_50px_-25px_rgba(0,0,0,0.5)]">
      <div className="text-xs uppercase tracking-[0.3em] text-gray-500 mb-2">Connected</div>
      <div className="text-lg font-semibold text-white mb-4">Trusted Tools</div>
      <div className="grid grid-cols-3 gap-2">
        {apps.map((app) => (
          <div key={app} className="flex h-12 items-center justify-center rounded-xl border border-gp-muted/60 bg-gp-background/80">
            <AppIcon appName={app} />
          </div>
        ))}
      </div>
    </div>
  );
};

export default ToolsBox;
