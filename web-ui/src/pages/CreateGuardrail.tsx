import React, { useState, useEffect } from 'react';
import { 
  Shield, 
  Sparkles, 
  CheckCircle, 
  XCircle, 
  AlertTriangle, 
  Eye, 
  Code, 
  List, 
  RotateCcw,
  Loader2 
} from 'lucide-react';
import Editor from '@monaco-editor/react';
import DashboardLayout from '../components/layout/DashboardLayout';
import { 
  dashboardApi, 
  type PolicyDocument, 
  type PolicyRule,
  type GeneratePolicyRequest 
} from '../services/dashboardApi';

const EXAMPLE_ECOMMERCE = `Create a policy for an ecommerce agent that:
• Requires approval for orders over $1000
• Blocks orders with more than 50 items
• Blocks orders with more than 10 of the same item
• Denies refunds after 30 days
• Requires approval for refunds over $500
• Limits discounts to maximum 10%
• Only allows requests to shopzone-api.example.com
• Blocks suspicious user agents containing "bot"`;

const EXAMPLE_CITY_BRIEFING = `Create a policy for a city briefing agent with default deny that:
• Only allows geocoding requests to nominatim.openstreetmap.org
• Only allows weather requests to api.open-meteo.com
• Only allows daylight calculations from api.sunrise-sunset.org
• Allows webhook delivery to webhook.site
• Redacts "licence" and "boundingbox" fields from geocode responses
• Requires approval when wind speeds exceed 15 m/s
• Uses meta.stage field to identify request type`;

const CreateGuardrail: React.FC = () => {
  const [description, setDescription] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [agents, setAgents] = useState<Array<{ id: string; name: string; alias?: string | null }>>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [loadingAgents, setLoadingAgents] = useState(true);
  const [existingPolicy, setExistingPolicy] = useState<PolicyDocument | null>(null);
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  const [generatedPolicy, setGeneratedPolicy] = useState<PolicyDocument | null>(null);
  const [policyJson, setPolicyJson] = useState('');
  const [showEditor, setShowEditor] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isModifying, setIsModifying] = useState(false);
  const [error, setError] = useState('');

  // Load tenant ID and agents on mount
  useEffect(() => {
    const loadData = async () => {
      try {
        setLoadingAgents(true);
        
        // Load tenant metadata
        const metadata = await dashboardApi.getTenantMetadata();
        setTenantId(metadata.tenant.id);
        
        // Load agents
        const agentsResponse = await dashboardApi.getAgents();
        setAgents(agentsResponse.agents);
        
        setLoadingAgents(false);
      } catch (err) {
        setError('Failed to load tenant information or agents');
        console.error('Data load error:', err);
        setLoadingAgents(false);
      }
    };
    loadData();
  }, []);

  // Load policy when agent is selected
  useEffect(() => {
    const loadPolicy = async () => {
      if (!selectedAgentId) {
        setExistingPolicy(null);
        setGeneratedPolicy(null);
        setPolicyJson('');
        return;
      }

      try {
        setLoadingPolicy(true);
        setError('');
        
        const response = await dashboardApi.listPolicies(selectedAgentId);
        
        if (response.policies.length > 0) {
          // Use the first (most recent) policy
          const policy = response.policies[0].policy;
          setExistingPolicy(policy);
          setGeneratedPolicy(policy);
          setPolicyJson(normalizePolicy(policy));
          setShowEditor(false);
        } else {
          // No policy exists for this agent
          setExistingPolicy(null);
          setGeneratedPolicy(null);
          setPolicyJson('');
        }
        
        setLoadingPolicy(false);
      } catch (err) {
        console.error('Failed to load policy:', err);
        setError('Failed to load existing policy');
        setLoadingPolicy(false);
      }
    };

    loadPolicy();
  }, [selectedAgentId]);

  const handleGenerate = async () => {
    if (!description.trim()) {
      setError('Please enter a policy description');
      return;
    }

    if (!tenantId) {
      setError('Tenant information not loaded');
      return;
    }

    if (!selectedAgentId) {
      setError('Please select a target agent');
      return;
    }

    setIsGenerating(true);
    setError('');

    try {
      const request: GeneratePolicyRequest = {
        description: description.trim(),
        scope: {
          tenant_id: tenantId,
          agent_id: selectedAgentId,
          tool_id: '*',
        },
      };

      const response = await dashboardApi.generatePolicy(request);
      setGeneratedPolicy(response.policy);
      setPolicyJson(normalizePolicy(response.policy));
      setShowEditor(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate policy');
      console.error('Generation error:', err);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleJsonChange = (value: string | undefined) => {
    if (!value) return;
    setPolicyJson(value);
    
    try {
      const parsed = JSON.parse(value);
      setGeneratedPolicy(parsed);
      setError('');
    } catch {
      // Invalid JSON - don't update policy object
      setError('Invalid JSON - please fix syntax errors');
    }
  };

  const handleModifyWithAI = async () => {
    if (!description.trim()) {
      setError('Please describe the modifications you want to make');
      return;
    }

    if (!existingPolicy) {
      setError('No existing policy to modify');
      return;
    }

    setIsModifying(true);
    setError('');

    try {
      const modificationPrompt = `Modify the following existing policy based on this request: "${description.trim()}"

EXISTING POLICY:
${JSON.stringify(existingPolicy, null, 2)}

Return the COMPLETE modified policy as valid JSON. Maintain the same structure and only change what's needed based on the request.`;

      const request: GeneratePolicyRequest = {
        description: modificationPrompt,
        scope: {
          tenant_id: tenantId,
          agent_id: selectedAgentId,
          tool_id: '*',
        },
      };

      const response = await dashboardApi.generatePolicy(request);
      setGeneratedPolicy(response.policy);
      setPolicyJson(normalizePolicy(response.policy));
      setShowEditor(false);
      setDescription('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to modify policy');
      console.error('Modification error:', err);
    } finally {
      setIsModifying(false);
    }
  };

  const handleStartOver = () => {
    setGeneratedPolicy(existingPolicy);
    if (existingPolicy) {
      setPolicyJson(normalizePolicy(existingPolicy));
    } else {
      setPolicyJson('');
    }
    setDescription('');
    setShowEditor(false);
    setError('');
  };

  const handleUseExample = (example: string) => {
    setDescription(example);
    setError('');
  };

  // Normalize policy JSON to maintain consistent field order
  const normalizePolicy = (policy: PolicyDocument): string => {
    const normalized = {
      policy_id: policy.policy_id,
      schema_version: policy.schema_version,
      name: policy.name,
      description: policy.description,
      scope: {
        tenant_id: policy.scope.tenant_id,
        agent_id: policy.scope.agent_id || '*',
        tool_id: policy.scope.tool_id || '*',
      },
      default_effect: policy.default_effect,
      rules: policy.rules,
      ...(policy.metadata ? { metadata: policy.metadata } : {}),
    };
    return JSON.stringify(normalized, null, 2);
  };

  const getEffectColor = (effect: string) => {
    switch (effect) {
      case 'allow':
        return 'bg-green-500/10 text-green-400 border-green-500';
      case 'deny':
        return 'bg-red-500/10 text-red-400 border-red-500';
      case 'require_approval':
        return 'bg-yellow-500/10 text-yellow-400 border-yellow-500';
      case 'redact':
        return 'bg-blue-500/10 text-blue-400 border-blue-500';
      default:
        return 'bg-gray-500/10 text-gray-400 border-gray-500';
    }
  };

  const getEffectIcon = (effect: string) => {
    switch (effect) {
      case 'allow':
        return <CheckCircle className="w-5 h-5" />;
      case 'deny':
        return <XCircle className="w-5 h-5" />;
      case 'require_approval':
        return <AlertTriangle className="w-5 h-5" />;
      case 'redact':
        return <Eye className="w-5 h-5" />;
      default:
        return <Shield className="w-5 h-5" />;
    }
  };

  const renderRuleSummary = (rule: PolicyRule, index: number) => (
    <div key={rule.id} className="bg-gray-800 border border-gray-700 rounded-lg p-4">
      <div className="flex items-start gap-3">
        <div className={`p-2 rounded-lg ${getEffectColor(rule.effect)}`}>
          {getEffectIcon(rule.effect)}
        </div>
        <div className="flex-1">
          <div className="flex items-center gap-2 mb-2">
            <span className="text-sm font-mono text-gray-400">#{index + 1}</span>
            <span className={`px-2 py-1 text-xs font-semibold rounded border ${getEffectColor(rule.effect)}`}>
              {rule.effect.toUpperCase()}
            </span>
            <span className="px-2 py-1 text-xs font-semibold rounded border border-gray-600 text-gray-300 bg-gray-700/50">
              {rule.phase}
            </span>
          </div>
          
          {rule.description && (
            <p className="text-white font-medium mb-2">{rule.description}</p>
          )}
          
          <div className="space-y-1 mb-2">
            <p className="text-xs text-gray-400 font-semibold mb-1">Match Conditions:</p>
            {rule.match.map((condition, idx) => (
              <div key={idx} className="text-sm font-mono text-gray-300 bg-gray-900 px-3 py-1 rounded">
                <span className="text-purple-400">{condition.jsonpath}</span>
                {' '}
                <span className="text-gray-500">{condition.operator}</span>
                {' '}
                {condition.value !== undefined && (
                  <span className="text-green-400">{JSON.stringify(condition.value)}</span>
                )}
                {condition.values !== undefined && (
                  <span className="text-green-400">{JSON.stringify(condition.values)}</span>
                )}
              </div>
            ))}
          </div>
          
          {rule.reason && (
            <p className="text-sm text-gray-400 italic">
              <span className="font-semibold">Reason:</span> {rule.reason}
            </p>
          )}
          
          {rule.redactions && rule.redactions.length > 0 && (
            <div className="mt-2">
              <p className="text-xs text-gray-400 font-semibold mb-1">Redactions:</p>
              {rule.redactions.map((redaction, idx) => (
                <div key={idx} className="text-sm font-mono text-gray-300 bg-gray-900 px-3 py-1 rounded">
                  {redaction.jsonpath} → {JSON.stringify(redaction.replacement || '[filtered]')}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <DashboardLayout children={
      <div className="max-w-6xl mx-auto px-4 py-8">
        {/* Page Header */}
        <div className="mb-8">
          <div className="flex items-center gap-4 mb-4">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center">
              <Shield className="w-7 h-7 text-white" />
            </div>
            <div>
              <h1 className="text-3xl font-bold text-white">Create Guardrail Policy</h1>
              <p className="text-gray-400 mt-1">Use AI to generate policy documents from natural language</p>
            </div>
          </div>
        </div>

        {/* Agent Selector */}
        <div className="mb-6 bg-gray-900 border border-gray-800 rounded-lg p-6">
          <h2 className="text-lg font-semibold text-white mb-3">Select Target Agent</h2>
          <p className="text-sm text-gray-400 mb-4">
            Choose which agent this policy will apply to.
          </p>
          
          {loadingAgents ? (
            <div className="flex items-center gap-2 text-gray-400">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading agents...</span>
            </div>
          ) : agents.length === 0 ? (
            <div className="text-gray-500 text-sm">
              No agents found in this tenant. Please create an agent first.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {agents.map((agent) => (
                <button
                  key={agent.id}
                  onClick={() => setSelectedAgentId(agent.id)}
                  className={`text-left p-4 rounded-lg border-2 transition-colors ${
                    selectedAgentId === agent.id
                      ? 'border-purple-500 bg-purple-500/10'
                      : 'border-gray-700 hover:border-gray-600 bg-gray-800'
                  }`}
                >
                  <div className="font-semibold text-white mb-1 truncate">
                    {agent.alias || agent.name}
                  </div>
                  <p className="text-xs text-gray-400 font-mono truncate">{agent.id}</p>
                </button>
              ))}
            </div>
          )}
          
          {selectedAgentId && agents.length > 0 && (
            <div className="mt-4 px-4 py-2 bg-blue-500/10 border border-blue-500 rounded-lg">
              <p className="text-sm text-blue-400">
                ✓ Policy will be scoped to: <span className="font-semibold">
                  {agents.find(a => a.id === selectedAgentId)?.alias || 
                   agents.find(a => a.id === selectedAgentId)?.name || 
                   selectedAgentId}
                </span>
              </p>
            </div>
          )}
        </div>

        {/* Error Display */}
        {error && (
          <div className="mb-6 bg-red-500/10 border border-red-500 text-red-400 px-4 py-3 rounded-lg">
            ⚠️ {error}
          </div>
        )}

        {/* Loading Policy State */}
        {loadingPolicy && (
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-8 flex flex-col items-center">
            <Loader2 className="w-12 h-12 animate-spin text-purple-500 mb-4" />
            <p className="text-gray-400">Loading policy for selected agent...</p>
          </div>
        )}

        {/* Generation/Modification Form */}
        {!loadingPolicy && !generatedPolicy && (
          <div className="space-y-6">
            <div className="bg-gray-900 border border-gray-800 rounded-lg p-6">
              <h2 className="text-xl font-semibold text-white mb-4">
                {existingPolicy ? 'Modify Existing Policy' : 'Describe Your Policy'}
              </h2>
              <p className="text-gray-400 mb-4">
                {existingPolicy 
                  ? 'Describe the changes you want to make to the existing policy. The AI will modify it based on your instructions.'
                  : 'Describe what you want your policy to do in plain English. Be specific about conditions, limits, and actions.'}
              </p>
              
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Example: Create a policy that requires approval for payments over $1000, blocks orders with more than 50 items, and only allows requests to api.example.com"
                className="w-full bg-gray-800 border border-gray-700 text-white p-4 rounded-lg focus:border-purple-500 focus:outline-none focus:ring-2 focus:ring-purple-500/20 font-mono text-sm"
                rows={10}
                disabled={isGenerating}
              />
              
              <button
                onClick={existingPolicy ? handleModifyWithAI : handleGenerate}
                disabled={isGenerating || isModifying || !description.trim() || !tenantId || !selectedAgentId}
                className="mt-4 bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-700 hover:to-blue-700 disabled:from-gray-700 disabled:to-gray-700 disabled:cursor-not-allowed text-white px-6 py-3 rounded-lg font-semibold flex items-center gap-2 transition-colors"
              >
                {(isGenerating || isModifying) ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    {existingPolicy ? 'Modifying Policy...' : 'Generating Policy...'}
                  </>
                ) : (
                  <>
                    <Sparkles className="w-5 h-5" />
                    {existingPolicy ? 'Modify with AI' : 'Generate Policy'}
                  </>
                )}
              </button>
            </div>

            {/* Example Templates */}
            <div className="bg-gray-900 border border-gray-800 rounded-lg p-6">
              <h2 className="text-xl font-semibold text-white mb-4">Example Templates</h2>
              <p className="text-gray-400 mb-4">Click to use an example as a starting point:</p>
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <button
                  onClick={() => handleUseExample(EXAMPLE_ECOMMERCE)}
                  className="text-left border border-gray-700 hover:bg-gray-800 hover:border-purple-500 text-gray-300 p-4 rounded-lg transition-colors"
                  disabled={isGenerating}
                >
                  <h3 className="text-sm font-semibold text-white mb-2">🛍️ Ecommerce Agent</h3>
                  <p className="text-xs text-gray-400">Payment limits, order validation, fraud prevention</p>
                </button>
                
                <button
                  onClick={() => handleUseExample(EXAMPLE_CITY_BRIEFING)}
                  className="text-left border border-gray-700 hover:bg-gray-800 hover:border-purple-500 text-gray-300 p-4 rounded-lg transition-colors"
                  disabled={isGenerating}
                >
                  <h3 className="text-sm font-semibold text-white mb-2">🌆 City Briefing Agent</h3>
                  <p className="text-xs text-gray-400">Whitelist approach with API restrictions and redactions</p>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Policy Display (existing or generated) */}
        {!loadingPolicy && generatedPolicy && (
          <div className="space-y-6">
            {/* Policy Header Card */}
            <div className="bg-gray-900 border border-gray-800 rounded-lg p-6">
              {existingPolicy && (
                <div className="mb-4 px-4 py-2 bg-green-500/10 border border-green-500 rounded-lg">
                  <p className="text-sm text-green-400">
                    ✓ Editing existing policy for this agent
                  </p>
                </div>
              )}
              <div className="flex items-start justify-between mb-4">
                <div className="flex-1">
                  <h2 className="text-2xl font-bold text-white mb-2">{generatedPolicy.name}</h2>
                  {generatedPolicy.description && (
                    <p className="text-gray-400 mb-4">{generatedPolicy.description}</p>
                  )}
                  
                  <div className="flex flex-wrap gap-2">
                    <span className="px-3 py-1 text-xs font-mono rounded border border-gray-700 text-gray-300 bg-gray-800">
                      ID: {generatedPolicy.policy_id}
                    </span>
                    <span className={`px-3 py-1 text-xs font-semibold rounded border ${getEffectColor(generatedPolicy.default_effect)}`}>
                      Default: {generatedPolicy.default_effect.toUpperCase()}
                    </span>
                    <span className="px-3 py-1 text-xs font-semibold rounded border border-blue-500 text-blue-400 bg-blue-500/10">
                      {generatedPolicy.rules.length} {generatedPolicy.rules.length === 1 ? 'Rule' : 'Rules'}
                    </span>
                    <span className="px-3 py-1 text-xs font-semibold rounded border border-purple-500 text-purple-400 bg-purple-500/10">
                      Agent: {agents.find(a => a.id === generatedPolicy.scope.agent_id)?.alias ||
                        agents.find(a => a.id === generatedPolicy.scope.agent_id)?.name ||
                        generatedPolicy.scope.agent_id}
                    </span>
                  </div>
                </div>
              </div>
              
              <div className="flex gap-3">
                <button
                  onClick={() => setShowEditor(false)}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg font-semibold transition-colors ${
                    !showEditor
                      ? 'bg-purple-600 text-white'
                      : 'border border-gray-700 hover:bg-gray-800 text-gray-300'
                  }`}
                >
                  <List className="w-4 h-4" />
                  View Summary
                </button>
                
                <button
                  onClick={() => setShowEditor(true)}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg font-semibold transition-colors ${
                    showEditor
                      ? 'bg-purple-600 text-white'
                      : 'border border-gray-700 hover:bg-gray-800 text-gray-300'
                  }`}
                >
                  <Code className="w-4 h-4" />
                  Edit JSON
                </button>
                
                <button
                  onClick={handleStartOver}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg border border-gray-700 hover:bg-gray-800 text-gray-300 font-semibold transition-colors ml-auto"
                >
                  <RotateCcw className="w-4 h-4" />
                  Start Over
                </button>
              </div>
            </div>

            {/* Summary View */}
            {!showEditor && (
              <div className="bg-gray-900 border border-gray-800 rounded-lg p-6">
                <h3 className="text-xl font-semibold text-white mb-4">Policy Rules</h3>
                <p className="text-sm text-gray-400 mb-6">
                  Rules are evaluated in order. The first matching rule determines the action.
                </p>
                
                <div className="space-y-4">
                  {generatedPolicy.rules.map((rule, index) => renderRuleSummary(rule, index))}
                </div>
                
                {generatedPolicy.rules.length === 0 && (
                  <p className="text-center text-gray-500 py-8">No rules defined - default effect will apply to all requests</p>
                )}
              </div>
            )}

            {/* JSON Editor View */}
            {showEditor && (
              <div className="bg-gray-900 border border-gray-800 rounded-lg p-6">
                <h3 className="text-xl font-semibold text-white mb-4">Edit Policy JSON</h3>
                <p className="text-sm text-gray-400 mb-4">
                  Make changes to the JSON below. Changes will update the summary view.
                </p>
                
                <div className="border border-gray-700 rounded-lg overflow-hidden">
                  <Editor
                    height="600px"
                    defaultLanguage="json"
                    theme="vs-dark"
                    value={policyJson}
                    onChange={handleJsonChange}
                    options={{
                      minimap: { enabled: false },
                      fontSize: 14,
                      formatOnPaste: true,
                      formatOnType: true,
                      scrollBeyondLastLine: false,
                      automaticLayout: true,
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    } />
  );
};

export default CreateGuardrail;
