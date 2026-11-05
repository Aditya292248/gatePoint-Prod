import React from 'react';

const ToolList = ({ tools, selectedTool, onSelect }) => {
  return (
    <div className="bg-gradient-to-br from-gray-900/95 to-gray-800/95 backdrop-blur-sm border border-gray-700/50 rounded-2xl overflow-hidden shadow-xl shadow-black/20">
      <div className="bg-gradient-to-r from-gray-950/80 to-gray-900/80 backdrop-blur-sm border-b border-gray-700/50 px-6 py-4">
        <h3 className="text-sm font-bold text-gray-300 uppercase tracking-wider flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-gray-400"></div>
          Tools & Applications
        </h3>
      </div>
      <div className="p-4">
        {tools.map((tool) => {
          const Icon = tool.icon;
          return (
            <button
              key={tool.id}
              onClick={() => onSelect(tool.id)}
              className={`w-full flex items-center justify-between p-4 rounded-xl mb-3 transition-all duration-200 ${
                selectedTool === tool.id
                  ? 'bg-gray-600/20 border border-gray-500/50 shadow-lg shadow-gray-500/10'
                  : 'bg-gray-950/50 border border-gray-800/50 hover:border-gray-700/50 hover:bg-gray-900/50'
              }`}
            >
              <div className="flex items-center gap-4">
                <div
                  className={`w-12 h-12 rounded-xl flex items-center justify-center transition-all duration-200 ${
                    selectedTool === tool.id
                      ? 'bg-gradient-to-br from-gray-600 to-gray-500 shadow-lg'
                      : 'bg-gray-800/80'
                  }`}
                >
                  <Icon className="w-6 h-6 text-white" />
                </div>
                <div className="text-left">
                  <div className="text-sm font-semibold text-white">{tool.name}</div>
                  <div className="text-xs text-gray-400">{tool.count} intents</div>
                </div>
              </div>
              <div className="flex items-center gap-3">
                {tool.unread > 0 && (
                  <span className="flex items-center gap-1.5 rounded-full border border-gp-primary/30 bg-gp-primary/10 px-2.5 py-1 text-xs font-medium text-gp-primary">
                    <div className="h-1.5 w-1.5 rounded-full bg-gp-primary"></div>
                    {tool.unread}
                  </span>
                )}
                {tool.pending > 0 && (
                  <span className="flex items-center gap-1.5 text-xs text-orange-300 bg-orange-500/20 px-2.5 py-1 rounded-full border border-orange-500/30 font-medium">
                    <div className="w-1.5 h-1.5 rounded-full bg-orange-400"></div>
                    {tool.pending}
                  </span>
                )}
                {selectedTool === tool.id && (
                  <div className="w-6 h-6 rounded-full bg-gray-600 flex items-center justify-center">
                    <div className="w-2 h-2 rounded-full bg-white"></div>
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
