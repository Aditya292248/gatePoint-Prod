import React, { useState, useEffect, useMemo } from 'react';
import { useParams } from 'react-router-dom';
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
  Loader2,
  Save,
  Database,
  AlertCircle,
  ShoppingBag,
  Building2,
} from 'lucide-react';
import Editor from '@monaco-editor/react';
import DashboardLayout from '../components/layout/DashboardLayout';
import {
  dashboardApi,
  type PolicyDocument,
  type PolicyRule,
  type GeneratePolicyRequest,
} from '../services/dashboardApi';
import { API_BASE_URL } from '../config';
import { csrfHeaders, hasPortalSession } from '../utils/adminToken';

const formatDateTime = (value: string | null | undefined) => {
  if (!value) {
    return 'Unknown';
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return 'Unknown';
  }

  return date.toLocaleString();
};

const apiRequest = async <T = any,>(endpoint: string, options: RequestInit = {}): Promise<T> => {
  if (!hasPortalSession()) {
    throw new Error('You are not signed in. Please log in to continue.');
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...csrfHeaders(options.method),
      ...options.headers,
    },
  });

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('Your session has expired. Please log in again.');
    }
    throw new Error(`API request failed: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  return data as T;
};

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
  const { agentId } = useParams<{ agentId: string }>();
  const [description, setDescription] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([]);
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
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState('');
  const [policyExists, setPolicyExists] = useState(false);
  const [currentPolicyId, setCurrentPolicyId] = useState<string>('');

  const selectedAgent = useMemo(
    () => agents.find((agent) => agent.id === selectedAgentId) ?? null,
    [agents, selectedAgentId],
  );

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

  // Prefill selected agent from route
  useEffect(() => {
    if (agentId) {
      setSelectedAgentId(agentId);
    }
  }, [agentId]);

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

        const response = await apiRequest(`/v1/dashboard/policies/${selectedAgentId}`);
        const policy = response.policy?.policy_data || null;

        if (policy) {
          // Policy exists for this agent
          console.log('Backend response:', response);
          console.log('Policy ID from backend:', response.policy.policy_id);
          console.log('Policy ID from policy document:', policy.policy_id);
          setExistingPolicy(policy);
          setGeneratedPolicy(policy);
          setPolicyJson(normalizePolicy(policy));
          setPolicyExists(true);
          // Use the policy_id from the policy document itself (more reliable)
          // Handle case where policy_id might be corrupted with version (e.g., "refund-agent-guardrails:1")
          const cleanPolicyId = policy.policy_id.split(':')[0];
          console.log('Cleaned Policy ID:', cleanPolicyId);
          setCurrentPolicyId(cleanPolicyId);
          setShowEditor(false);
        } else {
          // No policy exists for this agent
          setExistingPolicy(null);
          setGeneratedPolicy(null);
          setPolicyJson('');
          setPolicyExists(false);
          setCurrentPolicyId('');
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
      setPolicyExists(false); // Generated policy doesn't exist in DB yet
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
      setPolicyExists(false); // Modified policy doesn't exist in DB yet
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
      setCurrentPolicyId('');
    }
    setDescription('');
    setShowEditor(false);
    setError('');
  };

  const handleUseExample = (example: string) => {
    setDescription(example);
    setError('');
  };

  // Save policy handler
  const handleSave = async () => {
    if (!generatedPolicy) {
      setError('No policy to save');
      return;
    }

    // Validate JSON
    try {
      JSON.parse(policyJson);
    } catch {
      setError('Invalid JSON. Please fix syntax errors before saving.');
      return;
    }

    setIsSaving(true);
    setError('');
    setSaveSuccess('');

    try {
      if (policyExists) {
        // UPDATE existing policy
        console.log('Updating existing policy...');
        console.log('Current Policy ID:', currentPolicyId);
        console.log('Generated Policy ID:', generatedPolicy.policy_id);
        // Ensure we use a clean policy ID (remove any version suffix)
        const cleanPolicyId = currentPolicyId.split(':')[0];
        console.log('Final Policy ID for update:', cleanPolicyId);
        await dashboardApi.updatePolicy(cleanPolicyId, generatedPolicy);
        setSaveSuccess('Policy updated successfully!');
        // Update existingPolicy to current (for future diffs)
        setExistingPolicy({ ...generatedPolicy });
      } else {
        // CREATE new policy
        console.log('Creating new policy...');
        await dashboardApi.createPolicy(generatedPolicy);
        setSaveSuccess('Policy created successfully!');
        // Mark as existing now
        setPolicyExists(true);
        setCurrentPolicyId(generatedPolicy.policy_id);
        setExistingPolicy({ ...generatedPolicy });
      }

      // Clear success message after 3 seconds
      setTimeout(() => setSaveSuccess(''), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save policy');
    } finally {
      setIsSaving(false);
    }
  };

  // Check if there are unsaved changes
  const hasUnsavedChanges =
    existingPolicy && generatedPolicy && JSON.stringify(existingPolicy) !== JSON.stringify(generatedPolicy);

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
        return 'bg-gp-primary/10 text-gp-primary border-gp-primary/40';
      default:
        return 'bg-[#070707]/60 text-gray-300 border-gp-muted/60';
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
        return <Eye className="w-5 h-5 text-gp-primary" />;
      default:
        return <Shield className="w-5 h-5" />;
    }
  };

  const renderRuleSummary = (rule: PolicyRule, index: number) => (
    <div key={rule.id} className="bg-[#070707]/60 border border-gp-muted/50 rounded-xl p-6">
      <div className="flex items-start gap-4">
        <div className={`p-3 rounded-xl ${getEffectColor(rule.effect)}`}>{getEffectIcon(rule.effect)}</div>
        <div className="flex-1">
          <div className="flex items-center gap-3 mb-3">
            <span className="text-sm font-mono text-gray-400">#{index + 1}</span>
            <span
              className={`inline-flex items-center gap-2 px-3 py-1 text-xs font-semibold rounded-full border ${getEffectColor(rule.effect)} bg-[#080808]/60`}
            >
              <span
                className={`w-2 h-2 rounded-full ${rule.effect === 'allow' ? 'bg-green-400' : rule.effect === 'deny' ? 'bg-red-400' : rule.effect === 'require_approval' ? 'bg-yellow-400' : 'bg-gp-primary'}`}
              ></span>
              {rule.effect.toUpperCase()}
            </span>
            <span className="inline-flex items-center gap-2 px-3 py-1 text-xs font-semibold rounded-full border border-gp-muted/40 text-gray-300 bg-[#2e2e2e]/40">
              <span className="w-2 h-2 rounded-full bg-gray-400"></span>
              {rule.phase}
            </span>
          </div>

          {rule.description && <p className="text-white font-medium mb-4 text-lg">{rule.description}</p>}

          <div className="space-y-3 mb-4">
            <p className="text-sm text-gray-400 font-semibold">Match Conditions:</p>
            {rule.match.map((condition, idx) => (
              <div
                key={idx}
                className="text-sm font-mono text-gray-300 bg-[#0e0e0e]/80 px-4 py-2 rounded-lg border border-gp-muted/60"
              >
                <span className="text-gp-primary">{condition.jsonpath}</span>{' '}
                <span className="text-gray-500">{condition.operator}</span>{' '}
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
            <p className="text-sm text-gray-400 italic mb-3">
              <span className="font-semibold">Reason:</span> {rule.reason}
            </p>
          )}

          {rule.redactions && rule.redactions.length > 0 && (
            <div className="space-y-3">
              <p className="text-sm text-gray-400 font-semibold">Redactions:</p>
              {rule.redactions.map((redaction, idx) => (
                <div
                  key={idx}
                  className="text-sm font-mono text-gray-300 bg-[#0e0e0e]/80 px-4 py-2 rounded-lg border border-gp-muted/60"
                >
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
    <DashboardLayout
      children={
        <div className="max-w-6xl mx-auto px-4 py-8">
          {/* Page Header */}
          <div className="mb-12">
            <div className="max-w-3xl">
              <h1 className="text-4xl font-bold text-white mb-3 tracking-tight">Create Guardrail Policy</h1>
              <p className="text-lg text-gray-300 leading-relaxed">Generate AI policies from natural language</p>
            </div>
          </div>

          {/* Agent Context */}
          <div className="mb-8 bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-8">
            <div className="mb-6">
              <h2 className="text-2xl font-semibold text-white mb-2">Agent context</h2>
              <p className="text-gray-300">
                Policies created on this page are automatically scoped to the agent in your URL.
              </p>
            </div>

            {loadingAgents ? (
              <div className="flex items-center justify-center py-8 text-gray-400">
                <Loader2 className="w-5 h-5 animate-spin" />
                <span className="ml-2 text-sm">Loading agent details…</span>
              </div>
            ) : !selectedAgentId ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-100">
                Choose an agent from the dashboard to create a policy.
              </div>
            ) : !selectedAgent ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-100">
                We couldn’t load details for this agent. Refresh your agents list or return to the overview.
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gp-muted/60 bg-[#0e0e0e]/90 p-6">
                <div>
                  <p className="text-sm text-gray-400">Policy target</p>
                  <h3 className="mt-1 text-xl font-semibold text-white">{selectedAgent.name}</h3>
                  <p className="mt-2 font-mono text-xs text-gray-500">{selectedAgent.id}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Status</p>
                  <p className="mt-1 text-sm font-semibold text-white">{selectedAgent.status}</p>
                  <p className="mt-2 text-xs text-gray-500">Created {formatDateTime(selectedAgent.createdAt)}</p>
                </div>
              </div>
            )}
          </div>

          {/* Error Display */}
          {error && (
            <div className="mb-8 bg-red-500/10 border border-red-500/30 text-red-400 px-6 py-4 rounded-xl">
              <div className="flex items-center gap-3">
                <AlertTriangle className="w-5 h-5 flex-shrink-0" />
                <span className="font-medium">{error}</span>
              </div>
            </div>
          )}

          {/* Loading Policy State */}
          {loadingPolicy && (
            <div className="bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-12 flex flex-col items-center">
              <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-full border border-gp-primary/30 bg-gp-primary/10">
                <Loader2 className="h-8 w-8 animate-spin text-gp-primary" />
              </div>
              <h3 className="text-lg font-medium text-white mb-2">Loading Policy</h3>
              <p className="text-gray-400 text-center">Loading policy for selected agent...</p>
            </div>
          )}

          {/* Generation/Modification Form */}
          {!loadingPolicy && !generatedPolicy && (
            <div className="space-y-8">
              <div className="bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-8">
                <div className="mb-6">
                  <h2 className="text-2xl font-semibold text-white mb-3">
                    {existingPolicy ? 'Modify Policy' : 'Describe Policy'}
                  </h2>
                  <p className="text-gray-300">
                    {existingPolicy
                      ? 'Describe the changes you want to make'
                      : 'Describe what you want your policy to do'}
                  </p>
                </div>

                <div className="space-y-4">
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={
                      existingPolicy
                        ? 'Add approval for orders over $500, change default to deny...'
                        : 'Require approval for payments over $1000, block large orders...'
                    }
                    className="w-full bg-[#070707]/60 border border-gp-muted/50 text-white p-6 rounded-xl focus:border-gp-primary/60 focus:outline-none focus:ring-2 focus:ring-gp-primary/25 text-base leading-relaxed resize-none transition-all duration-200"
                    rows={8}
                    disabled={isGenerating || isModifying}
                  />

                  <button
                    onClick={existingPolicy ? handleModifyWithAI : handleGenerate}
                    disabled={isGenerating || isModifying || !description.trim() || !tenantId || !selectedAgentId}
                    className="w-full rounded-xl bg-gradient-to-r from-gp-primary to-[#2fb2ff] px-8 py-4 text-lg font-semibold text-white shadow-[0_32px_90px_-55px_rgba(58,140,255,0.7)] transition-all duration-200 hover:-translate-y-0.5 hover:from-[#4b97ff] hover:to-[#4cc9ff] hover:shadow-[0_42px_110px_-60px_rgba(58,140,255,0.75)] disabled:translate-y-0 disabled:from-gray-700 disabled:to-gray-700 disabled:cursor-not-allowed"
                  >
                    {isGenerating || isModifying ? (
                      <>
                        <Loader2 className="w-6 h-6 animate-spin" />
                        {existingPolicy ? 'Modifying Policy...' : 'Generating Policy...'}
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-6 h-6" />
                        {existingPolicy ? 'Modify with AI' : 'Generate Policy'}
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Example Templates */}
              <div className="bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-8">
                <div className="mb-6">
                  <h2 className="text-2xl font-semibold text-white mb-3">Examples</h2>
                  <p className="text-gray-300">Click to use as a starting point:</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <button
                    onClick={() => handleUseExample(EXAMPLE_ECOMMERCE)}
                    className="group rounded-xl border border-gp-muted/50 bg-[#070707]/55 p-6 text-left text-gray-300 transition-all duration-200 hover:-translate-y-1 hover:border-gp-primary/50 hover:bg-[#070707]/70 hover:shadow-[0_28px_70px_-45px_rgba(58,140,255,0.55)]"
                    disabled={isGenerating || isModifying}
                  >
                    <div className="flex items-start gap-4">
                      <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-green-500/30 bg-green-500/10">
                        <ShoppingBag className="h-6 w-6 text-green-400" />
                      </div>
                      <div className="flex-1">
                        <h3 className="mb-2 text-lg font-semibold text-white transition-colors group-hover:text-green-300">
                          Ecommerce
                        </h3>
                        <p className="text-sm text-gray-400">Payment limits, order validation, fraud prevention</p>
                      </div>
                    </div>
                  </button>

                  <button
                    onClick={() => handleUseExample(EXAMPLE_CITY_BRIEFING)}
                    className="group rounded-xl border border-gp-muted/50 bg-[#070707]/55 p-6 text-left text-gray-300 transition-all duration-200 hover:-translate-y-1 hover:border-gp-primary/50 hover:bg-[#070707]/70 hover:shadow-[0_28px_70px_-45px_rgba(58,140,255,0.55)]"
                    disabled={isGenerating || isModifying}
                  >
                    <div className="flex items-start gap-4">
                      <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-gp-primary/30 bg-gp-primary/10">
                        <Building2 className="h-6 w-6 text-gp-primary" />
                      </div>
                      <div className="flex-1">
                        <h3 className="mb-2 text-lg font-semibold text-white transition-colors group-hover:text-gp-primary">
                          City Briefing
                        </h3>
                        <p className="text-sm text-gray-400">API restrictions, data redactions, approval workflows</p>
                      </div>
                    </div>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Policy Display (existing or generated) */}
          {!loadingPolicy && generatedPolicy && (
            <div className="space-y-8">
              {/* Policy Header Card */}
              <div className="bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-8">
                {existingPolicy && (
                  <div className="mb-6 p-4 bg-green-500/10 border border-green-500/30 rounded-xl">
                    <div className="flex items-center gap-3">
                      <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse"></div>
                      <p className="text-green-300 font-medium">Editing existing policy for this agent</p>
                    </div>
                  </div>
                )}
                <div className="flex items-start justify-between mb-6">
                  <div className="flex-1">
                    <h2 className="text-3xl font-bold text-white mb-3">{generatedPolicy.name}</h2>
                    {generatedPolicy.description && (
                      <p className="text-gray-300 text-lg mb-6 leading-relaxed">{generatedPolicy.description}</p>
                    )}

                    <div className="flex flex-wrap gap-3">
                      <span className="inline-flex items-center gap-2 px-4 py-2 text-sm font-mono rounded-xl border border-gp-muted/50 text-gray-300 bg-[#070707]/60">
                        <span className="w-2 h-2 rounded-full bg-gray-400"></span>
                        ID: {generatedPolicy.policy_id}
                      </span>
                      <span
                        className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-xl border ${getEffectColor(generatedPolicy.default_effect)}`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${generatedPolicy.default_effect === 'allow' ? 'bg-green-400' : generatedPolicy.default_effect === 'deny' ? 'bg-red-400' : 'bg-yellow-400'}`}
                        ></span>
                        Default: {generatedPolicy.default_effect.toUpperCase()}
                      </span>
                      <span className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-xl border border-gp-primary/30 bg-gp-primary/10 text-gp-primary">
                        <span className="w-2 h-2 rounded-full bg-gp-primary"></span>
                        {generatedPolicy.rules.length} {generatedPolicy.rules.length === 1 ? 'Rule' : 'Rules'}
                      </span>
                      <span className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-xl border border-gp-primary/30 bg-gp-primary/10 text-gp-primary">
                        <span className="w-2 h-2 rounded-full bg-gp-primary"></span>
                        Agent:{' '}
                        {agents.find((a) => a.id === generatedPolicy.scope.agent_id)?.name ||
                          generatedPolicy.scope.agent_id}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex gap-4">
                  <button
                    onClick={() => setShowEditor(false)}
                    className={`flex items-center gap-3 rounded-xl px-6 py-3 font-semibold transition-all duration-200 ${
                      !showEditor
                        ? 'bg-gp-primary text-white shadow-[0_30px_70px_-40px_rgba(58,140,255,0.65)]'
                        : 'border border-gp-muted/50 bg-[#070707]/60 text-gray-300 hover:bg-[#070707]'
                    }`}
                  >
                    <List className="w-5 h-5" />
                    View Summary
                  </button>

                  <button
                    onClick={() => setShowEditor(true)}
                    className={`flex items-center gap-3 rounded-xl px-6 py-3 font-semibold transition-all duration-200 ${
                      showEditor
                        ? 'bg-gp-primary text-white shadow-[0_30px_70px_-40px_rgba(58,140,255,0.65)]'
                        : 'border border-gp-muted/50 bg-[#070707]/60 text-gray-300 hover:bg-[#070707]'
                    }`}
                  >
                    <Code className="w-5 h-5" />
                    Edit JSON
                  </button>

                  <button
                    onClick={handleStartOver}
                    className="flex items-center gap-3 px-6 py-3 rounded-xl bg-[#070707]/60 hover:bg-[#070707] text-gray-300 font-semibold border border-gp-muted/50 transition-all duration-200 ml-auto"
                  >
                    <RotateCcw className="w-5 h-5" />
                    Start Over
                  </button>
                </div>
              </div>

              {/* Summary View */}
              {!showEditor && (
                <div className="bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-8">
                  <div className="mb-6">
                    <h3 className="text-2xl font-semibold text-white mb-3">Policy Rules</h3>
                    <p className="text-gray-300">Rules are evaluated in order</p>
                  </div>

                  <div className="space-y-6">
                    {generatedPolicy.rules.map((rule, index) => renderRuleSummary(rule, index))}
                  </div>

                  {generatedPolicy.rules.length === 0 && (
                    <div className="text-center py-12">
                      <div className="w-16 h-16 rounded-full bg-[#070707] flex items-center justify-center mx-auto mb-4">
                        <Shield className="w-8 h-8 text-gray-500" />
                      </div>
                      <h3 className="text-lg font-medium text-white mb-2">No rules defined</h3>
                      <p className="text-gray-400">Default effect will apply to all requests</p>
                    </div>
                  )}

                  {/* Save Button Section */}
                  <div className="flex items-center justify-between pt-6 border-t border-gp-muted/60">
                    <div className="flex items-center gap-4">
                      {/* Save Button */}
                      <button
                        onClick={handleSave}
                        disabled={isSaving || !generatedPolicy}
                        className={`flex items-center gap-3 rounded-xl px-6 py-3 font-semibold transition-all duration-200 ${
                          isSaving || !generatedPolicy
                            ? 'cursor-not-allowed bg-[#2e2e2e] text-gray-500'
                            : hasUnsavedChanges
                              ? 'bg-gradient-to-r from-gp-primary to-[#2fb2ff] text-white shadow-[0_30px_80px_-50px_rgba(58,140,255,0.7)] hover:-translate-y-0.5 hover:from-[#4b97ff] hover:to-[#4cc9ff] hover:shadow-[0_40px_110px_-60px_rgba(58,140,255,0.75)]'
                              : 'bg-[#2e2e2e] text-gray-400'
                        }`}
                      >
                        {isSaving ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            Saving...
                          </>
                        ) : (
                          <>
                            <Save className="w-4 h-4" />
                            {policyExists ? 'Update Policy' : 'Save Policy'}
                          </>
                        )}
                      </button>

                      {/* Status Indicators */}
                      {hasUnsavedChanges && !isSaving && (
                        <span className="text-sm text-yellow-400 flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4" />
                          Unsaved changes
                        </span>
                      )}

                      {!hasUnsavedChanges && policyExists && !isSaving && (
                        <span className="text-sm text-green-400 flex items-center gap-2">
                          <CheckCircle className="w-4 h-4" />
                          All changes saved
                        </span>
                      )}
                    </div>

                    {/* Policy Status */}
                    <div className="text-sm text-gray-400">
                      {policyExists ? (
                        <span className="flex items-center gap-2">
                          <Database className="w-4 h-4" />
                          Policy exists in database
                        </span>
                      ) : (
                        <span className="flex items-center gap-2">
                          <AlertCircle className="w-4 h-4" />
                          New policy (not saved yet)
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Success Message */}
                  {saveSuccess && (
                    <div className="mt-4 bg-green-500/10 border border-green-500 text-green-400 px-4 py-3 rounded-lg flex items-center gap-2">
                      <CheckCircle className="w-5 h-5" />
                      {saveSuccess}
                    </div>
                  )}
                </div>
              )}

              {/* JSON Editor View */}
              {showEditor && (
                <div className="bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-8">
                  <div className="mb-6">
                    <h3 className="text-2xl font-semibold text-white mb-3">Edit JSON</h3>
                    <p className="text-gray-300">Make changes to the JSON below</p>
                  </div>

                  <div className="border border-gp-muted/50 rounded-xl overflow-hidden">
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

                  {/* Save Button Section */}
                  <div className="flex items-center justify-between pt-6 border-t border-gp-muted/60">
                    <div className="flex items-center gap-4">
                      {/* Save Button */}
                      <button
                        onClick={handleSave}
                        disabled={isSaving || !generatedPolicy}
                        className={`flex items-center gap-3 rounded-xl px-6 py-3 font-semibold transition-all duration-200 ${
                          isSaving || !generatedPolicy
                            ? 'cursor-not-allowed bg-[#2e2e2e] text-gray-500'
                            : hasUnsavedChanges
                              ? 'bg-gradient-to-r from-gp-primary to-[#2fb2ff] text-white shadow-[0_30px_80px_-50px_rgba(58,140,255,0.7)] hover:-translate-y-0.5 hover:from-[#4b97ff] hover:to-[#4cc9ff] hover:shadow-[0_40px_110px_-60px_rgba(58,140,255,0.75)]'
                              : 'bg-[#2e2e2e] text-gray-400'
                        }`}
                      >
                        {isSaving ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            Saving...
                          </>
                        ) : (
                          <>
                            <Save className="w-4 h-4" />
                            {policyExists ? 'Update Policy' : 'Save Policy'}
                          </>
                        )}
                      </button>

                      {/* Status Indicators */}
                      {hasUnsavedChanges && !isSaving && (
                        <span className="text-sm text-yellow-400 flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4" />
                          Unsaved changes
                        </span>
                      )}

                      {!hasUnsavedChanges && policyExists && !isSaving && (
                        <span className="text-sm text-green-400 flex items-center gap-2">
                          <CheckCircle className="w-4 h-4" />
                          All changes saved
                        </span>
                      )}
                    </div>

                    {/* Policy Status */}
                    <div className="text-sm text-gray-400">
                      {policyExists ? (
                        <span className="flex items-center gap-2">
                          <Database className="w-4 h-4" />
                          Policy exists in database
                        </span>
                      ) : (
                        <span className="flex items-center gap-2">
                          <AlertCircle className="w-4 h-4" />
                          New policy (not saved yet)
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Success Message */}
                  {saveSuccess && (
                    <div className="mt-4 bg-green-500/10 border border-green-500 text-green-400 px-4 py-3 rounded-lg flex items-center gap-2">
                      <CheckCircle className="w-5 h-5" />
                      {saveSuccess}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      }
    />
  );
};

export default CreateGuardrail;
