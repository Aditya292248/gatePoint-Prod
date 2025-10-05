import React from 'react';

const ToolList = ({ tools, selectedTool, onSelect }) => {
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
      <div className="bg-gray-950 border-b border-gray-800 px-4 py-3">
        <h3 className="text-sm font-semibold text-gray-400">TOOLS & APPS</h3>
      </div>
      <div className="p-2">
        {tools.map((tool) => {
          const Icon = tool.icon;
          return (
            <button
              key={tool.id}
              onClick={() => onSelect(tool.id)}
              className={`w-full flex items-center justify-between p-3 rounded-lg mb-2 transition-all ${
                selectedTool === tool.id
                  ? 'bg-purple-500/20 border border-purple-500/50'
                  : 'bg-gray-950 border border-gray-800 hover:border-gray-700'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${
                  selectedTool === tool.id
                    ? 'bg-gradient-to-br from-purple-600 to-blue-600'
                    : 'bg-gray-800'
                }`}>
                  <Icon className="w-5 h-5 text-white" />
                </div>
                <div className="text-left">
                  <div className="text-sm font-semibold text-white">{tool.name}</div>
                  <div className="text-xs text-gray-500">{tool.count} intents</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {tool.unread > 0 && (
                  <div className="flex items-center gap-1 px-2 py-1 bg-purple-500/20 rounded text-xs text-purple-300 font-semibold">
                    {tool.unread}
                    <span className="hidden xl:inline">new</span>
                  </div>
                )}
                {tool.pending > 0 && (
                  <div className="flex items-center gap-1 px-2 py-1 bg-yellow-500/20 rounded text-xs text-yellow-400 font-semibold">
                    {tool.pending}
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default ToolList;
