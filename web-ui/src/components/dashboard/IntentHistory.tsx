import React from 'react';
import { Check, X, FileText } from 'lucide-react';

const IntentHistory = ({ intents, selectedTool, toolName, onApprove, onDeny }) => {
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden h-[700px] flex flex-col">
      <div className="bg-gray-950 border-b border-gray-800 px-6 py-4 flex-shrink-0">
        <h3 className="text-lg font-semibold text-white">Intent History</h3>
        <p className="text-sm text-gray-500">{toolName || 'Select a tool'}</p>
      </div>
      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        {intents.length === 0 ? (
          <div className="flex items-center justify-center h-full text-gray-500">
            <div className="text-center">
              <FileText className="w-16 h-16 mx-auto mb-4 opacity-20" />
              <p>No intent history</p>
            </div>
          </div>
        ) : (
          intents.map((intent) => (
            <div key={intent.id} className="flex justify-end">
              <div className={`max-w-2xl rounded-lg px-4 py-3 ${
                intent.status === 'pending'
                  ? 'bg-yellow-500/10 border border-yellow-500/30'
                  : intent.status === 'succeeded'
                  ? 'bg-green-500/10 border border-green-500/30'
                  : 'bg-red-500/10 border border-red-500/30'
              }`}>
                <div className="mb-2">
                  <p className="text-sm text-gray-200 mb-1">{intent.intent}</p>
                  <span className="text-xs text-gray-500">{intent.timestamp}</span>
                </div>
                {intent.status === 'pending' ? (
                  <div className="flex gap-2 mt-3">
                    <button
                      onClick={() => onApprove(intent.id)}
                      className="flex items-center gap-2 px-4 py-2 bg-green-600 hover:bg-green-700 rounded-lg text-sm font-semibold transition-colors"
                    >
                      <Check className="w-4 h-4" />
                      Approve
                    </button>
                    <button
                      onClick={() => onDeny(intent.id)}
                      className="flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 rounded-lg text-sm font-semibold transition-colors"
                    >
                      <X className="w-4 h-4" />
                      Deny
                    </button>
                  </div>
                ) : (
                  <div className={`text-sm font-semibold mt-2 ${
                    intent.status === 'succeeded' ? 'text-green-400' : 'text-red-400'
                  }`}>
                    {intent.status === 'succeeded' ? '✓ Succeeded' : '✗ Failed'}
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export default IntentHistory;
