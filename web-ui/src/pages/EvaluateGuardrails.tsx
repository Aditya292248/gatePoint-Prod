import React, { useState, useEffect, useMemo } from 'react';
import { useParams } from 'react-router-dom';
import {
  Play,
  CheckCircle,
  XCircle,
  AlertTriangle,
  Loader2,
  Shield,
  Eye,
  Download,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  FileText,
} from 'lucide-react';
import DashboardLayout from '../components/layout/DashboardLayout';
import {
  dashboardApi,
  type TestScenario,
  type TestEvaluationResult,
  type EvaluationSummary,
} from '../services/dashboardApi';

const EvaluateGuardrails: React.FC = () => {
  const { agentId } = useParams<{ agentId: string }>();
  const [tenantId, setTenantId] = useState('');
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [loadingAgents, setLoadingAgents] = useState(true);
  
  // Policy state
  const [policy, setPolicy] = useState<any>(null);
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  
  // Tests state
  const [tests, setTests] = useState<TestScenario[]>([]);
  const [loadingTests, setLoadingTests] = useState(false);
  
  // Evaluation state
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [evaluationResults, setEvaluationResults] = useState<TestEvaluationResult[]>([]);
  const [evaluationSummary, setSummary] = useState<EvaluationSummary | null>(null);
  const [expandedResults, setExpandedResults] = useState<Set<string>>(new Set());

  // UI state
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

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

  const selectedAgent = useMemo(
    () => agents.find((agent) => agent.id === selectedAgentId) ?? null,
    [agents, selectedAgentId],
  );

  // Sync selected agent from route
  useEffect(() => {
    if (agentId) {
      setSelectedAgentId(agentId);
    }
  }, [agentId]);

  // Load tenant and agents on mount
  useEffect(() => {
    const loadData = async () => {
      try {
        setLoadingAgents(true);
        const metadata = await dashboardApi.getTenantMetadata();
        setTenantId(metadata.tenant.id);
        
        const agentsResponse = await dashboardApi.getAgents();
        setAgents(agentsResponse.agents);
        
        setLoadingAgents(false);
      } catch (err) {
        setError('Failed to load agents');
        setLoadingAgents(false);
      }
    };
    loadData();
  }, []);

  // Load policy and tests when agent is selected
  useEffect(() => {
    const loadAgentData = async () => {
      if (!selectedAgentId || !tenantId) {
        setPolicy(null);
        setTests([]);
        setEvaluationResults([]);
        setSummary(null);
        return;
      }

      setLoadingPolicy(true);
      setLoadingTests(true);
      setError('');

      try {
        // Load policy
        const policyData = await dashboardApi.getPolicy(tenantId, selectedAgentId);
        
        if (policyData) {
          setPolicy(policyData);
        } else {
          setError('No policy found for this agent. Create a policy first.');
          setPolicy(null);
        }

        // Load tests
        const testsResponse = await dashboardApi.getTests(selectedAgentId);
        setTests(testsResponse.tests || []);

        if (testsResponse.tests.length === 0) {
          setError('No test scenarios found for this agent. Create tests first.');
        }
      } catch (err) {
        setError('Failed to load agent data');
        setPolicy(null);
        setTests([]);
      } finally {
        setLoadingPolicy(false);
        setLoadingTests(false);
      }
    };

    loadAgentData();
  }, [selectedAgentId, tenantId]);

  const handleRunAllTests = async () => {
    if (!selectedAgentId || tests.length === 0) {
      setError('No tests available to run');
      return;
    }

    setIsEvaluating(true);
    setError('');
    setSuccessMessage('');
    setEvaluationResults([]);
    setSummary(null);

    try {
      const response = await dashboardApi.evaluateTests({
        agent_id: selectedAgentId,
        // Don't pass test_ids to run all tests
      });

      setEvaluationResults(response.results);
      setSummary(response.summary);
      setSuccessMessage(`Evaluated ${response.summary.total} tests. ${response.summary.passed} passed, ${response.summary.failed} failed.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to evaluate tests');
    } finally {
      setIsEvaluating(false);
    }
  };

  const toggleResultExpanded = (testId: string) => {
    setExpandedResults(prev => {
      const newSet = new Set(prev);
      if (newSet.has(testId)) {
        newSet.delete(testId);
      } else {
        newSet.add(testId);
      }
      return newSet;
    });
  };

  const getEffectIcon = (effect: string) => {
    switch (effect) {
      case 'allow':
        return <CheckCircle className="w-4 h-4 text-green-400" />;
      case 'deny':
        return <XCircle className="w-4 h-4 text-red-400" />;
      case 'require_approval':
        return <AlertTriangle className="w-4 h-4 text-yellow-400" />;
      case 'redact':
        return <Eye className="w-4 h-4 text-gp-primary" />;
      default:
        return <Shield className="w-4 h-4 text-gray-400" />;
    }
  };

  const getEffectColor = (effect: string) => {
    switch (effect) {
      case 'allow':
        return 'bg-green-500/10 text-green-400 border-green-500/30';
      case 'deny':
        return 'bg-red-500/10 text-red-400 border-red-500/30';
      case 'require_approval':
        return 'bg-yellow-500/10 text-yellow-400 border-yellow-500/30';
      case 'redact':
        return 'bg-gp-primary/10 text-gp-primary border-gp-primary/30';
      case 'error':
        return 'bg-[#070707]/60 text-gray-300 border-gp-muted/50';
      default:
        return 'bg-[#070707]/60 text-gray-300 border-gp-muted/50';
    }
  };

  const handleExportResults = () => {
    if (evaluationResults.length === 0) return;

    const exportData = {
      agent_id: selectedAgentId,
      policy_name: policy?.name || 'Unknown Policy',
      evaluated_at: new Date().toISOString(),
      summary: evaluationSummary,
      results: evaluationResults,
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `evaluation-results-${selectedAgentId}-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <DashboardLayout>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        {/* Page Header */}
        <div className="mb-12">
          <h1 className="text-4xl font-bold tracking-tight text-white mb-2">
            Evaluate Guardrails
          </h1>
          <p className="text-gray-400">
            Run test scenarios against your agent policies and see detailed results
          </p>
        </div>

        {/* Agent Context */}
        <div className="mb-8 bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-6 shadow-2xl">
          <h2 className="text-2xl font-semibold text-white mb-3">Agent context</h2>
          <p className="text-sm text-gray-400">
            Evaluations run against the agent referenced in this workspace.
          </p>

          {loadingAgents ? (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-gp-muted/60 bg-[#0e0e0e]/90 px-4 py-3 text-sm text-gray-400">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading agent details…
            </div>
          ) : !selectedAgentId ? (
            <div className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
              Select an agent from the dashboard to evaluate guardrails.
            </div>
          ) : !selectedAgent ? (
            <div className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
              Agent details are unavailable. Refresh the page or return to the agents overview.
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gp-muted/60 bg-[#0e0e0e]/90 px-5 py-4">
              <div>
                <p className="text-xs uppercase tracking-wide text-gray-500">Agent</p>
                <h3 className="mt-1 text-lg font-semibold text-white">{selectedAgent.name}</h3>
                <p className="mt-1 font-mono text-xs text-gray-500">{selectedAgent.id}</p>
              </div>
              <div className="text-right">
                <p className="text-xs uppercase tracking-wide text-gray-500">Status</p>
                <p className="mt-1 text-sm font-semibold text-white">{selectedAgent.status}</p>
                <p className="mt-1 text-xs text-gray-500">Created {formatDateTime(selectedAgent.createdAt)}</p>
              </div>
            </div>
          )}
        </div>

        {/* Error/Success Messages */}
        {error && (
          <div className="mb-8 bg-red-500/10 border border-red-500/20 text-red-400 px-4 py-3 rounded-xl">
            {error}
          </div>
        )}

        {successMessage && (
          <div className="mb-8 bg-green-500/10 border border-green-500/20 text-green-400 px-4 py-3 rounded-xl flex items-center gap-2">
            <CheckCircle className="w-5 h-5" />
            {successMessage}
          </div>
        )}

        {/* Policy and Tests Summary */}
        {selectedAgentId && policy && tests.length > 0 && !loadingPolicy && !loadingTests && (
          <div className="mb-8 space-y-4">
            {/* Policy Summary */}
            <div className="bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-6 shadow-2xl">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-2xl font-semibold text-white">Active Policy</h2>
                <Shield className="w-6 h-6 text-gp-primary" />
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div>
                  <span className="text-sm text-gray-400">Policy Name</span>
                  <p className="text-white font-medium">{policy.name}</p>
                </div>
                <div>
                  <span className="text-sm text-gray-400">Policy ID</span>
                  <p className="text-white font-mono text-sm">{policy.policy_id}</p>
                </div>
                <div>
                  <span className="text-sm text-gray-400">Rules</span>
                  <p className="text-white font-medium">{policy.rules?.length || 0}</p>
                </div>
                <div>
                  <span className="text-sm text-gray-400">Default Effect</span>
                  <p className="text-white font-medium capitalize">{policy.default_effect}</p>
                </div>
              </div>
            </div>

            {/* Tests Summary */}
            <div className="bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-2xl font-semibold text-white mb-1">Test Scenarios</h2>
                  <p className="text-gray-400">{tests.length} test{tests.length !== 1 ? 's' : ''} ready to run</p>
                </div>
                <button
                  onClick={handleRunAllTests}
                  disabled={isEvaluating || tests.length === 0}
                  className="flex items-center gap-2 rounded-xl bg-gp-primary px-6 py-3 font-medium text-white transition-all duration-200 shadow-[0_20px_45px_-25px_rgba(58,140,255,0.65)] hover:-translate-y-0.5 hover:bg-[#5da0ff] hover:shadow-[0_24px_55px_-30px_rgba(58,140,255,0.75)] disabled:translate-y-0 disabled:bg-[#2e2e2e] disabled:text-white/60 disabled:shadow-none"
                >
                  {isEvaluating ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      Running Tests...
                    </>
                  ) : (
                    <>
                      <Play className="w-5 h-5" />
                      Run All Tests
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Evaluation Summary */}
        {evaluationSummary && (
          <div className="mb-8 bg-[#0e0e0e]/80 backdrop-blur-sm border border-gp-muted/60 rounded-2xl p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-semibold text-white">Test Results</h2>
              <button
                onClick={handleExportResults}
                className="text-gray-400 hover:text-white flex items-center gap-2 text-sm"
              >
                <Download className="w-4 h-4" />
                Export Results
              </button>
            </div>

            {/* Summary Cards */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6">
              <div className="bg-[#070707]/60 rounded-xl p-4 border border-gp-muted/60">
                <div className="text-2xl font-bold text-white mb-1">{evaluationSummary.total}</div>
                <div className="text-sm text-gray-400">Total Tests</div>
              </div>
              <div className="bg-green-500/10 rounded-xl p-4 border border-green-500/30">
                <div className="text-2xl font-bold text-green-400 mb-1">{evaluationSummary.passed}</div>
                <div className="text-sm text-green-400">Passed</div>
              </div>
              <div className="bg-red-500/10 rounded-xl p-4 border border-red-500/30">
                <div className="text-2xl font-bold text-red-400 mb-1">{evaluationSummary.failed}</div>
                <div className="text-sm text-red-400">Failed</div>
              </div>
              <div className="bg-[#070707]/60 rounded-xl p-4 border border-gp-muted/50">
                <div className="text-2xl font-bold text-gray-400 mb-1">{evaluationSummary.errors}</div>
                <div className="text-sm text-gray-400">Errors</div>
              </div>
              <div className="rounded-xl border border-gp-primary/30 bg-gp-primary/10 p-4">
                <div className="mb-1 text-2xl font-bold text-gp-primary">{evaluationSummary.pass_rate}%</div>
                <div className="text-sm text-gp-primary">Pass Rate</div>
              </div>
            </div>

            {/* Individual Test Results */}
            <div className="space-y-3">
              {evaluationResults.map((result) => {
                const isExpanded = expandedResults.has(result.test_id);
                return (
                  <div
                    key={result.test_id}
                    className={`bg-[#070707]/60 border rounded-xl overflow-hidden transition-all duration-200 ${
                      result.passed
                        ? 'border-green-500/30'
                        : result.error
                        ? 'border-gp-muted/50'
                        : 'border-red-500/30'
                    }`}
                  >
                    {/* Test Header */}
                    <button
                      onClick={() => toggleResultExpanded(result.test_id)}
                      className="w-full p-4 flex items-center justify-between hover:bg-[#2e2e2e]/40 transition-colors"
                    >
                      <div className="flex items-center gap-3 flex-1 text-left">
                        {result.passed ? (
                          <CheckCircle className="w-5 h-5 text-green-400 flex-shrink-0" />
                        ) : result.error ? (
                          <AlertTriangle className="w-5 h-5 text-gray-400 flex-shrink-0" />
                        ) : (
                          <XCircle className="w-5 h-5 text-red-400 flex-shrink-0" />
                        )}
                        <div className="flex-1 min-w-0">
                          <h3 className="font-medium text-white truncate">{result.test_name}</h3>
                          <p className="text-sm text-gray-400 truncate">{result.test_description}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`text-xs px-2 py-1 rounded border ${getEffectColor(result.phase)}`}>
                            {result.phase}
                          </span>
                          <span className={`text-xs px-2 py-1 rounded border flex items-center gap-1 ${getEffectColor(result.actual_effect)}`}>
                            {getEffectIcon(result.actual_effect)}
                            {result.actual_effect}
                          </span>
                        </div>
                      </div>
                      {isExpanded ? (
                        <ChevronUp className="w-5 h-5 text-gray-400 ml-4" />
                      ) : (
                        <ChevronDown className="w-5 h-5 text-gray-400 ml-4" />
                      )}
                    </button>

                    {/* Test Details (Expanded) */}
                    {isExpanded && (
                      <div className="border-t border-gp-muted/60 p-4 space-y-4 bg-[#0e0e0e]/80">
                        {/* Expected vs Actual */}
                        <div className="grid md:grid-cols-2 gap-4">
                          <div>
                            <h4 className="text-sm font-medium text-gray-400 mb-2">Expected</h4>
                            <div className={`p-3 rounded-lg border ${getEffectColor(result.expected_effect)}`}>
                              <div className="flex items-center gap-2 mb-1">
                                {getEffectIcon(result.expected_effect)}
                                <span className="font-medium">{result.expected_effect}</span>
                              </div>
                              {result.expected_reason && (
                                <p className="text-sm mt-2">{result.expected_reason}</p>
                              )}
                            </div>
                          </div>
                          <div>
                            <h4 className="text-sm font-medium text-gray-400 mb-2">Actual</h4>
                            <div className={`p-3 rounded-lg border ${getEffectColor(result.actual_effect)}`}>
                              <div className="flex items-center gap-2 mb-1">
                                {getEffectIcon(result.actual_effect)}
                                <span className="font-medium">{result.actual_effect}</span>
                              </div>
                              {result.actual_reason && (
                                <p className="text-sm mt-2">{result.actual_reason}</p>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Matched Rule */}
                        {result.matched_rule && (
                          <div>
                            <h4 className="text-sm font-medium text-gray-400 mb-2">Matched Rule</h4>
                            <div className="bg-[#070707] rounded-lg p-3 border border-gp-muted/60">
                              <p className="text-white font-mono text-sm">
                                Rule ID: {result.matched_rule.id || 'N/A'}
                              </p>
                              {result.matched_rule.reason && (
                                <p className="text-gray-400 text-sm mt-1">{result.matched_rule.reason}</p>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Mock Data */}
                        <div>
                          <h4 className="text-sm font-medium text-gray-400 mb-2">Test Data</h4>
                          <pre className="bg-gp-background rounded-lg p-3 overflow-x-auto text-xs text-gray-300 font-mono border border-gp-muted/60">
                            {JSON.stringify(result.mock_data, null, 2)}
                          </pre>
                        </div>

                        {/* Error Details */}
                        {result.error && (
                          <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3">
                            <h4 className="text-sm font-medium text-red-400 mb-1">Error</h4>
                            <p className="text-sm text-red-300">{result.actual_reason}</p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Empty State - No Agent Selected */}
        {!selectedAgentId && !loadingAgents && (
          <div className="text-center py-16 bg-[#0e0e0e]/60 rounded-2xl border border-gp-muted/60">
            <Shield className="w-16 h-16 text-gray-600 mx-auto mb-4" />
            <h3 className="text-xl font-medium text-gray-400 mb-2">
              Select an agent to get started
            </h3>
            <p className="text-gray-500">
              Choose an agent to view its policy and run test scenarios
            </p>
          </div>
        )}

        {/* Empty State - No Tests */}
        {selectedAgentId && policy && tests.length === 0 && !loadingTests && (
          <div className="text-center py-16 bg-[#0e0e0e]/60 rounded-2xl border border-gp-muted/60">
            <FileText className="w-16 h-16 text-gray-600 mx-auto mb-4" />
            <h3 className="text-xl font-medium text-gray-400 mb-2">
              No test scenarios found
            </h3>
            <p className="text-gray-500 mb-4">
              Create test scenarios first to evaluate this agent's policy
            </p>
            <a
              href="/create-test"
              className="inline-flex items-center gap-2 rounded-xl bg-gp-primary px-6 py-3 font-medium text-white transition-all hover:-translate-y-0.5 hover:bg-[#5da0ff]"
            >
              <Play className="w-5 h-5" />
              Create Tests
            </a>
          </div>
        )}

        {/* Loading State */}
        {(loadingPolicy || loadingTests) && selectedAgentId && (
          <div className="text-center py-16">
            <Loader2 className="mx-auto mb-4 h-12 w-12 animate-spin text-gp-primary" />
            <p className="text-gray-400">Loading agent data...</p>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
};

export default EvaluateGuardrails;
