import React from 'react';
import { Check, X, FileText, Eye, EyeOff, Volume2, Loader2, ChevronDown, ChevronUp, Copy, Clock, User, Mail, Globe, Settings, Bot } from 'lucide-react';

const formatJson = (value) => {
  try {
    if (value === null || value === undefined) {
      return 'null';
    }
    if (typeof value === 'string') {
      return value;
    }
    return JSON.stringify(value, null, 2);
  } catch (error) {
    console.warn('Failed to format JSON:', error);
    return String(value || 'Invalid data');
  }
};

// Helper function to extract business context from args and response
const extractBusinessContext = (args, response, intent, toolId) => {
  const context = {
    intent: intent || `Call to ${toolId}`,
    request: {} as Record<string, any>,
    response: {} as Record<string, any>,
    metadata: {} as Record<string, any>
  };

  // Extract common request patterns
  if (args && typeof args === 'object') {
    const argsObj = args as any;
    
    // HTTP request patterns
    if (argsObj.url) {
      context.request.url = argsObj.url;
      context.request.method = argsObj.method || 'GET';
      
      // Extract payload data
      if (argsObj.payload) {
        const payload = argsObj.payload;
        if (typeof payload === 'object') {
          // Email patterns
          if (payload.to || payload.recipient || payload.email) {
            context.request.recipient = payload.to || payload.recipient || payload.email;
          }
          if (payload.subject) {
            context.request.subject = payload.subject;
          }
          if (payload.body || payload.message || payload.content) {
            context.request.message = payload.body || payload.message || payload.content;
          }
          
          // Generic key-value extraction
          Object.keys(payload).forEach(key => {
            if (key !== 'to' && key !== 'recipient' && key !== 'email' && 
                key !== 'subject' && key !== 'body' && key !== 'message' && key !== 'content') {
              context.request[key] = payload[key];
            }
          });
        }
      }
      
      // Extract headers for key info
      if (argsObj.headers) {
        if (argsObj.headers['Content-Type']) {
          context.request.contentType = argsObj.headers['Content-Type'];
        }
        if (argsObj.headers['Authorization']) {
          context.request.hasAuth = true;
        }
      }
    }
    
    // Direct key-value patterns
    Object.keys(args).forEach(key => {
      if (key !== 'url' && key !== 'method' && key !== 'headers' && key !== 'payload' && key !== 'timeout_ms') {
        context.request[key] = args[key];
      }
    });
  }

  // Extract response patterns
  if (response && typeof response === 'object') {
    const responseObj = response as any;
    
    // Common response patterns
    if (responseObj.id || responseObj.messageId) {
      context.response.id = responseObj.id || responseObj.messageId;
    }
    if (responseObj.status || responseObj.statusCode) {
      context.response.status = responseObj.status || responseObj.statusCode;
    }
    if (responseObj.message || responseObj.msg) {
      context.response.message = responseObj.message || responseObj.msg;
    }
    if (responseObj.success !== undefined) {
      context.response.success = responseObj.success;
    }
    if (responseObj.error || responseObj.errorMessage) {
      context.response.error = responseObj.error || responseObj.errorMessage;
    }
    
    // Generic response data
    Object.keys(responseObj).forEach(key => {
      if (key !== 'id' && key !== 'messageId' && key !== 'status' && key !== 'statusCode' &&
          key !== 'message' && key !== 'msg' && key !== 'success' && key !== 'error' && key !== 'errorMessage') {
        context.response[key] = responseObj[key];
      }
    });
  }

  return context;
};

// Helper function to copy text to clipboard
const copyToClipboard = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    console.error('Failed to copy text: ', err);
  }
};

// Helper function to truncate text
const truncateText = (text, maxLength = 100) => {
  if (!text || typeof text !== 'string') return text;
  return text.length > maxLength ? `${text.substring(0, maxLength)}...` : text;
};

// Helper function to format timestamp like narration
const formatNarrationTimestamp = (timestamp) => {
  const date = new Date(timestamp);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffHours / 24);
  
  if (diffHours < 1) {
    return "just now";
  } else if (diffHours < 24) {
    return `${diffHours} hour${diffHours > 1 ? 's' : ''} ago`;
  } else if (diffDays < 7) {
    return `${diffDays} day${diffDays > 1 ? 's' : ''} ago`;
  } else {
    return date.toLocaleDateString();
  }
};

// Helper function to describe tool call status
const describeToolCallStatus = (status) => {
  switch (status) {
    case 'succeeded':
      return 'It completed successfully';
    case 'failed':
      return 'It failed to complete';
    case 'pending':
      return 'It is currently pending';
    default:
      return `Status: ${status}`;
  }
};

// Helper function to create narration snippet like backend
const toNarrationSnippet = (value, maxLength = 100) => {
  if (value === null || value === undefined) {
    return null;
  }
  
  try {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    if (!serialized) {
      return null;
    }
    
    const normalized = serialized.replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return null;
    }
    
    if (normalized.length <= maxLength) {
      return normalized;
    }
    
    return `${normalized.slice(0, maxLength - 3)}...`;
  } catch (error) {
    return null;
  }
};

const emojiPrefixRegex = /^[\u{1F300}-\u{1FAFF}]\s*/u;

const getNarrationContext = (value) => {
  const normalized = (value ?? '').trim();
  if (!normalized) {
    return { normalized: '', sanitized: '', isAiNarration: false };
  }

  const hasEmojiPrefix = emojiPrefixRegex.test(normalized);
  const sanitized = normalized.replace(emojiPrefixRegex, '').trim();
  const lower = sanitized.toLowerCase();
  const isAiNarration =
    hasEmojiPrefix ||
    lower.startsWith('ai ') ||
    lower.startsWith('ai:') ||
    lower.startsWith('ai business') ||
    lower.startsWith('ai summary');

  return {
    normalized,
    sanitized,
    isAiNarration,
  };
};

// Business View Component
const BusinessView = ({ intent }) => {
  const businessContext = extractBusinessContext(intent.args, intent.response, intent.intent, intent.toolId);
  const [showMore, setShowMore] = React.useState({});
  const [narrationData, setNarrationData] = React.useState(null);
  const narrationContext = React.useMemo(() => getNarrationContext(narrationData), [narrationData]);
  const [loading, setLoading] = React.useState(false);
  const narrationContext = React.useMemo(() => getNarrationContext(narrationData), [narrationData]);

  const toggleShowMore = (section) => {
    setShowMore(prev => ({ ...prev, [section]: !prev[section] }));
  };

  // Generate AI-powered business summary using OpenAI
  const generateAISummary = async () => {
    if (loading || narrationData) return; // Don't fetch if already loading or loaded
    
    setLoading(true);
    
    // Try a simple AI test first, then detailed analysis
    try {
      // First try a simple test
      const simpleTest = `Hello, please respond with "AI is working" if you can read this message.`;
      
      
      const testResponse = await fetch(`http://localhost:3000/v1/dashboard/assistant/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Root-Admin-Token': document.cookie
            .split('; ')
            .find(row => row.startsWith('adminToken='))
            ?.split('=')[1] || ''
        },
        body: JSON.stringify({
          message: simpleTest,
          metadata: { source: 'text' }
        })
      });
      
      
      if (testResponse.ok) {
        const reader = testResponse.body?.getReader();
        if (reader) {
          let testResult = '';
          const decoder = new TextDecoder();
          
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            
            const chunk = decoder.decode(value);
            const lines = chunk.split('\n');
            
            for (const line of lines) {
              if (line.trim()) {
                try {
                  const data = JSON.parse(line);
                  if (data.type === 'message' && data.message && data.message.role === 'assistant') {
                    testResult += data.message.content;
                  }
                } catch (e) {
                  // Skip invalid JSON
                }
              }
            }
          }
          
          
          if (testResult && testResult.includes('AI is working')) {
            
            // AI is working, now try detailed analysis
            const detailedMessage = `Based on this intent execution data, provide a natural business summary:

Intent: ${intent.intent}
Status: ${intent.status}
Tool: ${intent.toolId}

Request: ${JSON.stringify(intent.args)}
Response: ${JSON.stringify(intent.response)}

Please analyze the actual data and provide specific insights about what happened.`;
            
            const detailedResponse = await fetch(`http://localhost:3000/v1/dashboard/assistant/chat`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Root-Admin-Token': document.cookie
                  .split('; ')
                  .find(row => row.startsWith('adminToken='))
                  ?.split('=')[1] || ''
              },
              body: JSON.stringify({
                message: detailedMessage,
                metadata: { source: 'text' }
              })
            });
            
            if (detailedResponse.ok) {
              const reader2 = detailedResponse.body?.getReader();
              if (reader2) {
                let detailedResult = '';
                const decoder2 = new TextDecoder();
                
                while (true) {
                  const { done, value } = await reader2.read();
                  if (done) break;
                  
                  const chunk = decoder2.decode(value);
                  const lines = chunk.split('\n');
                  
                  for (const line of lines) {
                    if (line.trim()) {
                      try {
                        const data = JSON.parse(line);
                        if (data.type === 'message' && data.message && data.message.role === 'assistant') {
                          detailedResult += data.message.content;
                        }
                      } catch (e) {
                        // Skip invalid JSON
                      }
                    }
                  }
                }
                
                
                if (detailedResult && detailedResult.length > 10) {
                  setNarrationData(detailedResult);
                  setLoading(false);
                  return;
                }
              }
            }
          }
        }
      }
      
      
    } catch (error) {
      console.error('AI test failed:', error);
    }
    
    // Fallback to template-based narration
    await fetchTemplateNarration();
    setLoading(false);
  };

  // Fallback to template-based narration
  const fetchTemplateNarration = async () => {
    try {
      const response = await fetch(`http://localhost:3000/v1/dashboard/tool-calls/${intent.id}/narrate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Root-Admin-Token': document.cookie
            .split('; ')
            .find(row => row.startsWith('adminToken='))
            ?.split('=')[1] || ''
        },
        body: JSON.stringify({})
      });
      
      if (response.ok) {
        const data = await response.json();
        setNarrationData(data.narration_text);
      }
    } catch (error) {
      console.error('Failed to fetch template narration:', error);
    }
  };

  // Generate narration-style summary using backend data or fallback to frontend
  const generateNarrationSummary = () => {
    // If we have backend narration data, use it
    if (narrationContext.normalized) {
      // Parse the narration text to extract structured information
      const baseText = narrationContext.sanitized || narrationContext.normalized;
      const lines = baseText.split('. ');
      const summaryParts: Array<{label: string, value: string}> = [];
      
      // Extract main description (usually first line)
      if (lines[0]) {
        summaryParts.push({
          label: "What happened",
          value: lines[0].trim()
        });
      }
      
      // Extract status and other info from remaining lines
      lines.slice(1).forEach(line => {
        const trimmed = line.trim();
        if (trimmed.includes('completed successfully') || trimmed.includes('succeeded')) {
          summaryParts.push({
            label: "Status",
            value: "It completed successfully"
          });
          summaryParts.push({
            label: "Result",
            value: "No additional action is required"
          });
        } else if (trimmed.includes('failed')) {
          summaryParts.push({
            label: "Status",
            value: "It failed to complete"
          });
        } else if (trimmed.includes('waiting for your approval') || trimmed.includes('pending')) {
          summaryParts.push({
            label: "Status",
            value: "It is currently pending"
          });
          summaryParts.push({
            label: "Action needed",
            value: "It is waiting for your approval"
          });
        } else if (trimmed.includes('Inputs:')) {
          summaryParts.push({
            label: "Inputs",
            value: trimmed.replace('Inputs:', '').trim()
          });
        } else if (trimmed.includes('Result:')) {
          summaryParts.push({
            label: "Result",
            value: trimmed.replace('Result:', '').trim()
          });
        } else if (trimmed.includes('because')) {
          summaryParts.push({
            label: "Error",
            value: trimmed.replace('It failed because', '').trim()
          });
        }
      });
      
      return summaryParts;
    }
    
    // Fallback to frontend generation with available data
    const agentName = intent.agentName || intent.agentId || "unknown agent";
    const intentName = intent.intent || `call to ${intent.toolId}`;
    const timestamp = formatNarrationTimestamp(intent.timestamp);
    const statusDescription = describeToolCallStatus(intent.status);
    
    const summaryParts: Array<{label: string, value: string}> = [];
    
    // Main description
    summaryParts.push({
      label: "What happened",
      value: `Intent "${intentName}" from agent ${agentName} ran ${timestamp} using the ${intent.toolId || 'unknown'} tool`
    });
    
    // Status
    summaryParts.push({
      label: "Status",
      value: statusDescription
    });
    
    // Error details if failed
    if (intent.status === 'failed' && intent.errorMessage) {
      summaryParts.push({
        label: "Error",
        value: intent.errorMessage
      });
    }
    
    // Approval status if pending
    if (intent.status === 'pending') {
      summaryParts.push({
        label: "Action needed",
        value: "It is waiting for your approval"
      });
    }
    
    // Success message if succeeded
    if (intent.status === 'succeeded') {
      summaryParts.push({
        label: "Result",
        value: "No additional action is required"
      });
    }
    
    return summaryParts;
  };

  // Generate AI summary when component mounts
  React.useEffect(() => {
    generateAISummary();
  }, [intent.id]);

  const narrationSummary = generateNarrationSummary();

  const renderKeyValuePairs = (data, section, maxItems = 3) => {
    const entries = Object.entries(data);
    if (entries.length === 0) return null;

    const visibleEntries = showMore[section] ? entries : entries.slice(0, maxItems);
    const hasMore = entries.length > maxItems;

    return (
      <div className="space-y-2">
        {visibleEntries.map(([key, value]) => (
          <div key={key} className="flex items-start gap-3">
            <span className="text-gray-400 text-sm font-medium min-w-0 flex-shrink-0">
              {key.replace(/([A-Z])/g, ' $1').replace(/^./, str => str.toUpperCase())}:
            </span>
            <span className="text-gray-100 text-sm break-words">
              {typeof value === 'string' && value.length > 100 
                ? truncateText(value, showMore[section] ? 1000 : 100)
                : String(value)}
            </span>
          </div>
        ))}
        {hasMore && (
          <button
            onClick={() => toggleShowMore(section)}
            className="text-gray-400 hover:text-gray-300 text-xs font-medium"
          >
            {showMore[section] ? 'Show less' : `Show ${entries.length - maxItems} more`}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="bg-gray-50/5 border border-gray-200/20 rounded-lg p-4 space-y-4">
      {/* Narration Summary - Same info as Explain Intent */}
      <div className="bg-gray-900/20 border border-gray-500/30 rounded-lg p-4">
        <div className="mb-3 flex items-center gap-2">
          {narrationContext.isAiNarration ? (
            <Bot className="h-4 w-4 text-gp-primary" />
          ) : (
            <Volume2 className="h-4 w-4 text-gray-400" />
          )}
          <h4 className="text-sm font-semibold text-gray-300">
            {narrationContext.isAiNarration ? 'AI Business Summary' : 'Intent Summary'}
          </h4>
          <span className="text-xs text-gray-400/70">
            {narrationContext.isAiNarration ? '(Powered by GPT-4o-mini)' : '(Template-based)'}
          </span>
          {loading && (
            <div className="flex items-center gap-1">
              <div className="w-3 h-3 border border-gray-400 border-t-transparent rounded-full animate-spin"></div>
              <span className="text-xs text-gray-400/70">Generating...</span>
            </div>
          )}
        </div>
        {loading ? (
          <div className="space-y-2">
            <div className="animate-pulse">
              <div className="h-4 bg-gray-600/30 rounded w-full mb-2"></div>
              <div className="h-4 bg-gray-600/30 rounded w-5/6 mb-2"></div>
              <div className="h-4 bg-gray-600/30 rounded w-4/5"></div>
            </div>
          </div>
        ) : narrationContext.normalized ? (
          <div className="text-sm leading-relaxed text-gray-100">
            {narrationContext.sanitized || narrationContext.normalized}
          </div>
        ) : (
          <div className="text-sm text-gray-100 leading-relaxed">
            {(() => {
              const parts: string[] = [];
              
              // Build natural paragraph from structured data
              const mainDesc = narrationSummary.find(item => item.label === "What happened");
              const status = narrationSummary.find(item => item.label === "Status");
              const error = narrationSummary.find(item => item.label === "Error");
              const action = narrationSummary.find(item => item.label === "Action needed");
              const result = narrationSummary.find(item => item.label === "Result");
              const inputs = narrationSummary.find(item => item.label === "Inputs");
              const resultData = narrationSummary.find(item => item.label === "Result");
              
              if (mainDesc) parts.push(mainDesc.value);
              if (status) parts.push(status.value);
              if (error) parts.push(`It failed because ${error.value}`);
              if (action) parts.push(action.value);
              if (result) parts.push(result.value);
              if (inputs) parts.push(`Inputs: ${inputs.value}`);
              if (resultData && resultData.label === "Result" && resultData.value !== "No additional action is required") {
                parts.push(`Result: ${resultData.value}`);
              }
              
              return parts.join(". ") + ".";
            })()}
          </div>
        )}
      </div>


      {/* Business-Relevant Details Only */}
      {(() => {
        // Only show meaningful business data, not technical details
        const businessData: Record<string, any> = {};
        
        // Extract only business-relevant fields from request
        if (businessContext.request.recipient) businessData.recipient = businessContext.request.recipient;
        if (businessContext.request.subject) businessData.subject = businessContext.request.subject;
        if (businessContext.request.message) businessData.message = businessContext.request.message;
        if (businessContext.request.amount) businessData.amount = businessContext.request.amount;
        if (businessContext.request.customer) businessData.customer = businessContext.request.customer;
        
        // Extract only business-relevant fields from response
        if (businessContext.response.id && !businessContext.response.id.includes('http')) businessData.resultId = businessContext.response.id;
        if (businessContext.response.message) businessData.resultMessage = businessContext.response.message;
        if (businessContext.response.amount) businessData.resultAmount = businessContext.response.amount;
        if (businessContext.response.customer) businessData.resultCustomer = businessContext.response.customer;
        
        // Only show if we have meaningful business data
        if (Object.keys(businessData).length > 0) {
          return (
            <div>
              <h5 className="text-sm font-semibold text-gray-200 mb-2 flex items-center gap-2">
                <User className="w-4 h-4" />
                Key Business Information
              </h5>
              <div className="bg-gray-800/50 border border-gray-600/50 rounded-md p-3">
                {renderKeyValuePairs(businessData, 'business', 10)}
              </div>
            </div>
          );
        }
        return null;
      })()}

      {/* Error Message */}
      {intent.errorMessage && (
        <div>
          <h5 className="text-sm font-semibold text-red-400 mb-2">Error Details</h5>
          <div className="bg-red-900/20 border border-red-700/50 rounded-md p-3">
            <p className="text-red-200 text-sm">{intent.errorMessage}</p>
          </div>
        </div>
      )}

      {/* No Additional Business Data Message */}
      {!intent.errorMessage && (
        <div className="text-center py-2">
          <p className="text-gray-500 text-xs">
            For technical details, use the "Technical Details" view
          </p>
        </div>
      )}
    </div>
  );
};

// Technical Details View Component
const TechnicalDetailsView = ({ intent }) => {
  const [expandedSections, setExpandedSections] = React.useState({
    args: false,
    response: false,
    meta: false,
    error: false
  });

  const toggleSection = (section) => {
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  const copySection = (section, data) => {
    copyToClipboard(formatJson(data));
  };

  const renderCollapsibleSection = (title, data, sectionKey, icon, isEmpty = false) => {
    const hasData = data && (typeof data === 'object' ? Object.keys(data).length > 0 : true);
    
    if (!hasData && !isEmpty) return null;

    return (
      <div className="border border-gray-600 rounded-md">
        <button
          onClick={() => toggleSection(sectionKey)}
          className="w-full flex items-center justify-between p-3 hover:bg-gray-800/50 transition-colors"
        >
          <div className="flex items-center gap-2">
            {icon}
            <span className="text-sm font-semibold text-gray-200">{title}</span>
            {hasData && (
              <span className="text-xs text-gray-500">
                ({typeof data === 'object' ? Object.keys(data).length : 1} items)
              </span>
            )}
          </div>
          <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${
            expandedSections[sectionKey] ? 'rotate-180' : ''
          }`} />
        </button>
        
        {expandedSections[sectionKey] && (
          <div className="border-t border-gray-600 p-3 bg-gray-900/50">
            <div className="flex justify-between items-center mb-2">
              <span className="text-xs text-gray-400 font-medium">Raw JSON Data</span>
              {hasData && (
                <button
                  onClick={() => copySection(sectionKey, data)}
                  className="flex items-center gap-1 px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 rounded text-gray-300 transition-colors"
                >
                  <Copy className="w-3 h-3" />
                  Copy JSON
                </button>
              )}
            </div>
            <div className="bg-gray-950 border border-gray-700 rounded p-3 max-h-64 overflow-auto">
              <pre className="text-xs text-gray-200 font-mono leading-relaxed whitespace-pre-wrap">
                {hasData ? formatJson(data) : 'No data available'}
              </pre>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="bg-gray-50/5 border border-gray-200/20 rounded-lg p-4 space-y-4">
      {/* Header */}
      <div className="border-b border-gray-700 pb-3">
        <div className="flex items-center gap-2 mb-2">
          <Settings className="w-4 h-4 text-gray-400" />
          <h4 className="text-sm font-semibold text-gray-300">Technical Details</h4>
        </div>
        <p className="text-xs text-gray-400">Raw data for debugging and technical analysis</p>
      </div>

      {/* Request Data */}
      {renderCollapsibleSection(
        'Request Arguments',
        intent.args,
        'args',
        <Globe className="w-4 h-4 text-gray-400" />
      )}

      {/* Response Data */}
      {renderCollapsibleSection(
        'Response Data',
        intent.response,
        'response',
        <Check className="w-4 h-4 text-green-400" />
      )}

      {/* Metadata */}
      {renderCollapsibleSection(
        'Metadata',
        intent.meta,
        'meta',
        <Settings className="w-4 h-4 text-gray-400" />
      )}

      {/* Error Details */}
      {intent.errorMessage && renderCollapsibleSection(
        'Error Details',
        { message: intent.errorMessage, errorCode: intent.errorCode },
        'error',
        <X className="w-4 h-4 text-red-400" />,
        true
      )}

      {/* Schema (if exists) */}
      {(() => {
        let schema = null;
        if (intent.args && typeof intent.args === 'object' && intent.args !== null && 'schema' in intent.args) {
          schema = intent.args.schema;
        } else if (intent.meta && typeof intent.meta === 'object' && intent.meta !== null && 'schema' in intent.meta) {
          schema = intent.meta.schema;
        }
        
        return schema ? renderCollapsibleSection(
          'Schema Definition',
          schema,
          'schema',
          <FileText className="w-4 h-4 text-yellow-400" />
        ) : null;
      })()}
    </div>
  );
};

// Technical Details Modal Component
const TechnicalDetailsModal = ({ intent, isOpen, onClose }) => {
  const [expandedSections, setExpandedSections] = React.useState({
    args: false,
    response: false,
    meta: false,
    error: false
  });

  const toggleSection = (section) => {
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  const copyToClipboard = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      console.error('Failed to copy:', error);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-gray-900 border border-gray-700 rounded-lg max-w-5xl w-full max-h-[90vh] overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-700">
          <div className="flex items-center gap-2">
            <Settings className="w-5 h-5 text-gray-400" />
            <h3 className="text-lg font-semibold text-white">Technical Details</h3>
            <span className="text-sm text-gray-400">({intent.intent || intent.toolId})</span>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        {/* Modal Content */}
        <div className="p-4 overflow-y-auto max-h-[calc(90vh-80px)]">
          <div className="space-y-4">
            {/* Request Details */}
            {intent.args && (
              <div className="border border-gray-600 rounded-md">
                <button
                  onClick={() => toggleSection('args')}
                  className="w-full flex items-center justify-between p-3 hover:bg-gray-800/50 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-gray-400" />
                    <span className="text-sm font-semibold text-gray-200">Request Details</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        copyToClipboard(formatJson(intent.args), 'Request data');
                      }}
                      className="p-1 hover:bg-gray-700 rounded transition-colors"
                      title="Copy JSON"
                    >
                      <Copy className="w-3 h-3 text-gray-400" />
                    </button>
                    {expandedSections.args ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
                  </div>
                </button>
                {expandedSections.args && (
                  <div className="p-3 border-t border-gray-600 bg-gray-800/30">
                    <pre className="text-xs text-gray-300 whitespace-pre-wrap overflow-x-auto">
                      {formatJson(intent.args)}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {/* Response Details */}
            {intent.response && (
              <div className="border border-gray-600 rounded-md">
                <button
                  onClick={() => toggleSection('response')}
                  className="w-full flex items-center justify-between p-3 hover:bg-gray-800/50 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-green-400" />
                    <span className="text-sm font-semibold text-gray-200">Response Details</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        copyToClipboard(formatJson(intent.response), 'Response data');
                      }}
                      className="p-1 hover:bg-gray-700 rounded transition-colors"
                      title="Copy JSON"
                    >
                      <Copy className="w-3 h-3 text-gray-400" />
                    </button>
                    {expandedSections.response ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
                  </div>
                </button>
                {expandedSections.response && (
                  <div className="p-3 border-t border-gray-600 bg-gray-800/30">
                    <pre className="text-xs text-gray-300 whitespace-pre-wrap overflow-x-auto">
                      {formatJson(intent.response)}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {/* Metadata */}
            {intent.meta && (
              <div className="border border-gray-600 rounded-md">
                <button
                  onClick={() => toggleSection('meta')}
                  className="w-full flex items-center justify-between p-3 hover:bg-gray-800/50 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-yellow-400" />
                    <span className="text-sm font-semibold text-gray-200">Metadata</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        copyToClipboard(formatJson(intent.meta), 'Metadata');
                      }}
                      className="p-1 hover:bg-gray-700 rounded transition-colors"
                      title="Copy JSON"
                    >
                      <Copy className="w-3 h-3 text-gray-400" />
                    </button>
                    {expandedSections.meta ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
                  </div>
                </button>
                {expandedSections.meta && (
                  <div className="p-3 border-t border-gray-600 bg-gray-800/30">
                    <pre className="text-xs text-gray-300 whitespace-pre-wrap overflow-x-auto">
                      {formatJson(intent.meta)}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {/* Error Details */}
            {intent.errorMessage && (
              <div className="border border-red-600 rounded-md">
                <button
                  onClick={() => toggleSection('error')}
                  className="w-full flex items-center justify-between p-3 hover:bg-red-900/20 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <X className="w-4 h-4 text-red-400" />
                    <span className="text-sm font-semibold text-red-300">Error Details</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        copyToClipboard(intent.errorMessage, 'Error message');
                      }}
                      className="p-1 hover:bg-red-900/30 rounded transition-colors"
                      title="Copy Error"
                    >
                      <Copy className="w-3 h-3 text-red-400" />
                    </button>
                    {expandedSections.error ? <ChevronUp className="w-4 h-4 text-red-400" /> : <ChevronDown className="w-4 h-4 text-red-400" />}
                  </div>
                </button>
                {expandedSections.error && (
                  <div className="p-3 border-t border-red-600 bg-red-900/10">
                    <pre className="text-xs text-red-200 whitespace-pre-wrap overflow-x-auto">
                      {intent.errorMessage}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// Business View Modal Component
const BusinessViewModal = ({ intent, isOpen, onClose }) => {
  const businessContext = extractBusinessContext(intent.args, intent.response, intent.intent, intent.toolId);
  const [showMore, setShowMore] = React.useState({});
  const [narrationData, setNarrationData] = React.useState(null);
  const [loading, setLoading] = React.useState(false);

  const toggleShowMore = (section) => {
    setShowMore(prev => ({ ...prev, [section]: !prev[section] }));
  };

  // Generate AI summary when modal opens
  React.useEffect(() => {
    if (isOpen && !narrationData && !loading) {
      generateAISummary();
    }
  }, [isOpen]);

  // Generate AI-powered business summary using OpenAI
  const generateAISummary = async () => {
    if (loading || narrationData) return;
    
    setLoading(true);
    
    try {
      const simpleTest = `Hello, please respond with "AI is working" if you can read this message.`;
      
      const testResponse = await fetch(`http://localhost:3000/v1/dashboard/assistant/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Root-Admin-Token': document.cookie
            .split('; ')
            .find(row => row.startsWith('adminToken='))
            ?.split('=')[1] || ''
        },
        body: JSON.stringify({
          message: simpleTest,
          metadata: { source: 'text' }
        })
      });
      
      if (testResponse.ok) {
        const reader = testResponse.body?.getReader();
        if (reader) {
          let testResult = '';
          const decoder = new TextDecoder();
          
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            
            const chunk = decoder.decode(value);
            const lines = chunk.split('\n');
            
            for (const line of lines) {
              if (line.trim()) {
                try {
                  const data = JSON.parse(line);
                  if (data.type === 'message' && data.message && data.message.role === 'assistant') {
                    testResult += data.message.content;
                  }
                } catch (e) {
                  // Skip invalid JSON
                }
              }
            }
          }
          
          if (testResult && testResult.includes('AI is working')) {
            // AI is working, now try detailed analysis
            const detailedMessage = `Based on this intent execution data, provide a natural business summary:

Intent: ${intent.intent}
Status: ${intent.status}
Tool: ${intent.toolId}

Request: ${JSON.stringify(intent.args)}
Response: ${JSON.stringify(intent.response)}

Please analyze the actual data and provide specific insights about what happened.`;
            
            const detailedResponse = await fetch(`http://localhost:3000/v1/dashboard/assistant/chat`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Root-Admin-Token': document.cookie
                  .split('; ')
                  .find(row => row.startsWith('adminToken='))
                  ?.split('=')[1] || ''
              },
              body: JSON.stringify({
                message: detailedMessage,
                metadata: { source: 'text' }
              })
            });
            
            if (detailedResponse.ok) {
              const reader2 = detailedResponse.body?.getReader();
              if (reader2) {
                let detailedResult = '';
                const decoder2 = new TextDecoder();
                
                while (true) {
                  const { done, value } = await reader2.read();
                  if (done) break;
                  
                  const chunk = decoder2.decode(value);
                  const lines = chunk.split('\n');
                  
                  for (const line of lines) {
                    if (line.trim()) {
                      try {
                        const data = JSON.parse(line);
                        if (data.type === 'message' && data.message && data.message.role === 'assistant') {
                          detailedResult += data.message.content;
                        }
                      } catch (e) {
                        // Skip invalid JSON
                      }
                    }
                  }
                }
                
                if (detailedResult && detailedResult.length > 10) {
                  setNarrationData(detailedResult);
                  setLoading(false);
                  return;
                }
              }
            }
          }
        }
      }
      
      // Fallback to template-based narration
      await fetchTemplateNarration();
      
    } catch (error) {
      console.error('AI test failed:', error);
      await fetchTemplateNarration();
    } finally {
      setLoading(false);
    }
  };

  // Fallback to template-based narration
  const fetchTemplateNarration = async () => {
    try {
      const response = await fetch(`http://localhost:3000/v1/dashboard/tool-calls/${intent.id}/narrate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Root-Admin-Token': document.cookie
            .split('; ')
            .find(row => row.startsWith('adminToken='))
            ?.split('=')[1] || ''
        },
        body: JSON.stringify({})
      });
      
      if (response.ok) {
        const data = await response.json();
        setNarrationData(data.narration_text);
      }
    } catch (error) {
      console.error('Failed to fetch template narration:', error);
    }
  };

  const renderKeyValuePairs = (data, section, maxItems = 3) => {
    const entries = Object.entries(data);
    if (entries.length === 0) return null;

    const displayEntries = entries.slice(0, maxItems);
    const hasMore = entries.length > maxItems;

    return (
      <div className="space-y-2">
        {displayEntries.map(([key, value]) => (
          <div key={key} className="flex flex-col gap-1">
            <span className="text-xs font-medium text-gray-400">{key}:</span>
            <span className="text-sm text-gray-200 pl-2">
              {typeof value === 'string' && value.length > 100 
                ? showMore[section] 
                  ? value 
                  : truncateText(value)
                : String(value)
              }
            </span>
            {typeof value === 'string' && value.length > 100 && (
              <button
                onClick={() => toggleShowMore(section)}
                className="text-xs text-gray-400 hover:text-gray-300 self-start"
              >
                {showMore[section] ? 'Show less' : 'Show more'}
              </button>
            )}
          </div>
        ))}
        {hasMore && (
          <div className="text-xs text-gray-500">
            ... and {entries.length - maxItems} more items
          </div>
        )}
      </div>
    );
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-gray-900 border border-gray-700 rounded-lg max-w-4xl w-full max-h-[90vh] overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-700">
          <div className="flex items-center gap-2">
            <Eye className="w-5 h-5 text-gray-400" />
            <h3 className="text-lg font-semibold text-white">Business View</h3>
            <span className="text-sm text-gray-400">({intent.intent || intent.toolId})</span>
            {narrationContext.isAiNarration && (
              <span className="text-xs text-gray-400/70">(Powered by GPT-4o-mini)</span>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        {/* Modal Content */}
        <div className="p-4 overflow-y-auto max-h-[calc(90vh-80px)] space-y-4">
          {/* AI/Narration Summary */}
          <div className="bg-gray-900/20 border border-gray-500/30 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-3">
              <Volume2 className="w-4 h-4 text-gray-400" />
              <h4 className="text-sm font-semibold text-gray-300">
                {narrationContext.isAiNarration ? 'AI Business Summary' : 'Intent Summary'}
              </h4>
              {loading && (
                <div className="flex items-center gap-1">
                  <div className="w-3 h-3 border border-gray-400 border-t-transparent rounded-full animate-spin"></div>
                  <span className="text-xs text-gray-400/70">Generating...</span>
                </div>
              )}
            </div>
            {loading ? (
              <div className="space-y-2">
                <div className="animate-pulse">
                  <div className="h-4 bg-gray-600/30 rounded w-full mb-2"></div>
                  <div className="h-4 bg-gray-600/30 rounded w-5/6 mb-2"></div>
                  <div className="h-4 bg-gray-600/30 rounded w-4/5"></div>
                </div>
              </div>
            ) : narrationContext.normalized ? (
              <div className="text-sm leading-relaxed text-gray-100">
                {narrationContext.sanitized || narrationContext.normalized}
              </div>
            ) : (
              <div className="text-sm text-gray-500">Loading summary...</div>
            )}
          </div>

          {/* Business-Relevant Details Only */}
          {(() => {
            const businessData: Record<string, any> = {};
            
            if (businessContext.request.recipient) businessData.recipient = businessContext.request.recipient;
            if (businessContext.request.subject) businessData.subject = businessContext.request.subject;
            if (businessContext.request.message) businessData.message = businessContext.request.message;
            if (businessContext.request.amount) businessData.amount = businessContext.request.amount;
            if (businessContext.request.customer) businessData.customer = businessContext.request.customer;
            
            if (businessContext.response.id && !businessContext.response.id.includes('http')) businessData.resultId = businessContext.response.id;
            if (businessContext.response.message) businessData.resultMessage = businessContext.response.message;
            if (businessContext.response.amount) businessData.resultAmount = businessContext.response.amount;
            if (businessContext.response.customer) businessData.resultCustomer = businessContext.response.customer;
            
            if (Object.keys(businessData).length > 0) {
              return (
                <div>
                  <h5 className="text-sm font-semibold text-gray-200 mb-2 flex items-center gap-2">
                    <User className="w-4 h-4" />
                    Key Business Information
                  </h5>
                  <div className="bg-gray-800/50 border border-gray-600/50 rounded-md p-3">
                    {renderKeyValuePairs(businessData, 'business', 10)}
                  </div>
                </div>
              );
            }
            return null;
          })()}

          {/* Error Message */}
          {intent.errorMessage && (
            <div>
              <h5 className="text-sm font-semibold text-red-400 mb-2">Error Details</h5>
              <div className="bg-red-500/10 border border-red-500/30 rounded-md p-3">
                <p className="text-red-200 text-sm">{intent.errorMessage}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const IntentHistory = ({ intents, selectedTool, toolName, onApprove, onDeny, onBulkReadChange, onToggleRead }) => {
  const [expanded, setExpanded] = React.useState({});
  const [viewMode, setViewMode] = React.useState({}); // 'business' or 'technical'
  const [technicalModalOpen, setTechnicalModalOpen] = React.useState({});
  const [businessModalOpen, setBusinessModalOpen] = React.useState({});

  const toggleExpanded = (intentId, mode = 'business') => {
    setExpanded((prev) => ({
      ...prev,
      [intentId]: !prev[intentId],
    }));
    setViewMode((prev) => ({
      ...prev,
      [intentId]: mode,
    }));
  };

  const openTechnicalModal = (intentId) => {
    setTechnicalModalOpen((prev) => ({
      ...prev,
      [intentId]: true,
    }));
  };

  const closeTechnicalModal = (intentId) => {
    setTechnicalModalOpen((prev) => ({
      ...prev,
      [intentId]: false,
    }));
  };

  const openBusinessModal = (intentId) => {
    setBusinessModalOpen((prev) => ({
      ...prev,
      [intentId]: true,
    }));
  };

  const closeBusinessModal = (intentId) => {
    setBusinessModalOpen((prev) => ({
      ...prev,
      [intentId]: false,
    }));
  };

  const isExpanded = (intentId) => expanded[intentId];
  const getViewMode = (intentId) => viewMode[intentId] || 'business';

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
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-600/80 text-white hover:bg-gray-500 transition-colors"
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
                } ${intent.read ? '' : 'border-gray-500/50 shadow-[0_0_12px_rgba(168,85,247,0.35)]'}`}
              >
                <div className="flex items-start justify-between gap-4 mb-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${intent.read ? 'bg-gray-600' : 'bg-gray-400 animate-pulse'}`}></span>
                      <p className="text-sm text-gray-200 font-medium">{intent.intent}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 justify-end">
                    <button
                      onClick={() => openBusinessModal(intent.id)}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors bg-gray-800 text-gray-300 hover:bg-gray-700"
                    >
                      <Eye className="w-4 h-4" />
                      Business View
                    </button>
                    <button
                      onClick={() => openTechnicalModal(intent.id)}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors bg-gray-800 text-gray-300 hover:bg-gray-700"
                    >
                      <Settings className="w-4 h-4" />
                      Technical Details
                    </button>
                    <button
                      onClick={() => onToggleRead(intent.id, !intent.read)}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                        intent.read
                          ? 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                          : 'bg-gray-600/80 text-white hover:bg-gray-500'
                      }`}
                    >
                      {intent.read ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      {intent.read ? 'Mark unread' : 'Mark read'}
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
                  <div className="flex items-center justify-between mt-2">
                    <div className={`text-sm font-semibold ${
                    intent.status === 'succeeded' ? 'text-green-400' : 'text-red-400'
                  }`}>
                    {intent.status === 'succeeded' ? '✓ Succeeded' : '✗ Failed'}
                  </div>
                    <span className="text-xs text-gray-500">{intent.timestamp}</span>
                </div>
              )}
              </div>
            </div>
          ))
        )}
      </div>
      
      {/* Business View Modals */}
      {intents.map((intent) => (
        <BusinessViewModal
          key={`business-${intent.id}`}
          intent={intent}
          isOpen={businessModalOpen[intent.id] || false}
          onClose={() => closeBusinessModal(intent.id)}
        />
      ))}
      
      {/* Technical Details Modals */}
      {intents.map((intent) => (
        <TechnicalDetailsModal
          key={`technical-${intent.id}`}
          intent={intent}
          isOpen={technicalModalOpen[intent.id] || false}
          onClose={() => closeTechnicalModal(intent.id)}
        />
      ))}
    </div>
  );
};

export default IntentHistory;
