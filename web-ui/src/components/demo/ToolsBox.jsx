import AppIcon from '../ui/AppIcon';

const ToolsBox = () => {
  const apps = ['gmail', 'slack', 'notion', 'salesforce', 'google-drive', 'jira'];

  return (
    <div className="w-56 bg-gray-950 border border-gray-800 rounded-xl p-4 relative z-10">
      <div className="text-center font-semibold mb-3">External Tools</div>
      <div className="grid grid-cols-3 gap-2">
        {apps.map((app) => (
          <div key={app} className="bg-white rounded p-2 flex items-center justify-center">
            <AppIcon appName={app} />
          </div>
        ))}
      </div>
    </div>
  );
};

export default ToolsBox;
