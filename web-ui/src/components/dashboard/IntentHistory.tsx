import React from 'react';
import { Check, X, FileText, Eye, EyeOff, Volume2, Loader2, ChevronDown, ChevronUp } from 'lucide-react';

const formatJson = (value) => {
  try {
    return JSON.stringify(value, null, 2);
  } catch (error) {
    return String(value);
  }
};

const IntentHistory = ({ intents, selectedTool, toolName, onApprove, onDeny, onBulkReadChange, onToggleRead, onNarrateIntent, narratingIntentId }) => {
  const [expanded, setExpanded] = React.useState({});

  const toggleExpanded = (intentId) => {
    setExpanded((prev) => ({
      ...prev,
      [intentId]: !prev[intentId],
    }));
  };

  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden h-[700px] flex flex-col">
      <div className="bg-gray-950 border-b border-gray-800 px-6 py-4 flex-shrink-0">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold text-white">Intent History</h3>
            <p className="text-sm text-gray-500">{toolName || 'Select a tool'}</p>
          </div>
          {selectedTool && intents.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                onClick={() => onBulkReadChange(true)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-purple-600/80 text-white hover:bg-purple-600 transition-colors"
              >
                Mark all read
              </button>
              <button
                onClick={() => onBulkReadChange(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-800 text-gray-300 hover:bg-gray-700 transition-colors"
              >
                Mark all unread
              </button>
            </div>
          )}
        </div>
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
              <div
                className={`max-w-2xl w-full rounded-lg px-4 py-3 border transition-shadow ${
                  intent.status === 'pending'
                    ? 'bg-yellow-500/10 border-yellow-500/30'
                    : intent.status === 'succeeded'
                    ? 'bg-green-500/10 border-green-500/30'
                    : 'bg-red-500/10 border-red-500/30'
                } ${intent.read ? '' : 'border-purple-500/50 shadow-[0_0_12px_rgba(168,85,247,0.35)]'}`}
              >
                <div className="flex items-start justify-between gap-4 mb-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${intent.read ? 'bg-gray-600' : 'bg-purple-400 animate-pulse'}`}></span>
                      <p className="text-sm text-gray-200 font-medium">{intent.intent}</p>
                    </div>
                    <span className="text-xs text-gray-500 mt-1 block">{intent.timestamp}</span>
                  </div>
                  <div className="flex flex-wrap gap-2 justify-end">
                    <button
                      onClick={() => toggleExpanded(intent.id)}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-800 text-gray-300 hover:bg-gray-700 transition-colors"
                    >
                      {expanded[intent.id] ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      {expanded[intent.id] ? 'Hide details' : 'View details'}
                    </button>
                    <button
                      onClick={() => onToggleRead(intent.id, !intent.read)}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                        intent.read
                          ? 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                          : 'bg-purple-600/80 text-white hover:bg-purple-600'
                      }`}
                    >
                      {intent.read ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      {intent.read ? 'Mark unread' : 'Mark read'}
                    </button>
                    <button
                      onClick={() => onNarrateIntent(intent.id)}
                      disabled={narratingIntentId === intent.id}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                        narratingIntentId === intent.id
                          ? 'bg-gray-800 text-gray-400 cursor-not-allowed'
                          : 'bg-blue-600/80 text-white hover:bg-blue-600'
                      }`}
                    >
                      {narratingIntentId === intent.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Volume2 className="w-4 h-4" />
                      )}
                      {narratingIntentId === intent.id ? 'Explaining...' : 'Explain intent'}
                    </button>
                  </div>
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
              {expanded[intent.id] && (
                <div className="mt-3 space-y-3 rounded-lg border border-gray-800/60 bg-gray-950/50 p-3 text-xs text-gray-200">
                  {(() => {
                    const schema = intent && intent.args && typeof intent.args === 'object' && intent.args !== null && 'schema' in intent.args
                      ? intent.args.schema
                      : intent && intent.meta && typeof intent.meta === 'object' && intent.meta !== null && 'schema' in intent.meta
                        ? intent.meta.schema
                        : null;

                    if (!schema) {
                      return null;
                    }

                    return (
                      <div>
                        <p className="mb-1 font-semibold text-gray-300">Schema</p>
                        <pre className="max-h-48 overflow-auto rounded-md border border-gray-800/80 bg-gray-950 px-3 py-2 text-[11px] leading-relaxed">{formatJson(schema)}</pre>
                      </div>
                    );
                  })()}

                  {intent.args ? (
                    <div>
                      <p className="mb-1 font-semibold text-gray-300">Request</p>
                      <pre className="max-h-48 overflow-auto rounded-md border border-gray-800/80 bg-gray-950 px-3 py-2 text-[11px] leading-relaxed">{formatJson(intent.args)}</pre>
                    </div>
                  ) : null}

                  {intent.response ? (
                    <div>
                      <p className="mb-1 font-semibold text-gray-300">Response</p>
                      <pre className="max-h-48 overflow-auto rounded-md border border-gray-800/80 bg-gray-950 px-3 py-2 text-[11px] leading-relaxed">{formatJson(intent.response)}</pre>
                    </div>
                  ) : null}

                  {intent.meta ? (
                    <div>
                      <p className="mb-1 font-semibold text-gray-300">Metadata</p>
                      <pre className="max-h-48 overflow-auto rounded-md border border-gray-800/80 bg-gray-950 px-3 py-2 text-[11px] leading-relaxed">{formatJson(intent.meta)}</pre>
                    </div>
                  ) : null}

                  {intent.errorMessage ? (
                    <div>
                      <p className="mb-1 font-semibold text-gray-300">Error</p>
                      <pre className="rounded-md border border-gray-800/80 bg-gray-950 px-3 py-2 text-[11px] leading-relaxed text-red-300">{intent.errorMessage}</pre>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export default IntentHistory;
