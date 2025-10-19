import React, { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import {
  TestTube,
  Sparkles,
  Save,
  Trash2,
  Eye,
  X,
  Loader2,
  AlertTriangle,
  CheckCircle,
  Database,
  Clock,
  Target
} from 'lucide-react';
import DashboardLayout from '../components/layout/DashboardLayout';
import {
  dashboardApi,
  type TestScenario,
  type GenerateTestsRequest,
  type GenerateTestsResponse,
  type PolicyDocument
} from '../services/dashboardApi';

const CreateTest: React.FC = () => {
  const { agentId } = useParams<{ agentId: string }>();
  const [agents, setAgents] = useState<Array<{ id: string; name: string; alias?: string | null }>>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [loadingAgents, setLoadingAgents] = useState(true);
  const [agentPolicy, setAgentPolicy] = useState<PolicyDocument | null>(null);
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  
  const [description, setDescription] = useState('');
  const [numTests, setNumTests] = useState(5);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatedTests, setGeneratedTests] = useState<TestScenario[]>([]);
  const [savedTests, setSavedTests] = useState<TestScenario[]>([]);
  const [loadingSavedTests, setLoadingSavedTests] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  
  const [showPolicyModal, setShowPolicyModal] = useState(false);

  // Prefill selected agent from route
  useEffect(() => {
    if (agentId) {
      setSelectedAgentId(agentId);
    }
  }, [agentId]);

  // Load agents on mount
  useEffect(() => {
    const loadAgents = async () => {
      try {
        setLoadingAgents(true);
        const agentsResponse = await dashboardApi.getAgents();
        setAgents(agentsResponse.agents);
      } catch (err) {
        setError('Failed to load agents');
        console.error('Agents load error:', err);
      } finally {
        setLoadingAgents(false);
      }
    };
    loadAgents();
  }, []);

  // Load policy and saved tests when agent is selected
  useEffect(() => {
    const loadAgentData = async () => {
      if (!selectedAgentId) {
        setAgentPolicy(null);
        setSavedTests([]);
        return;
      }

      try {
        setLoadingPolicy(true);
        setLoadingSavedTests(true);
        setError('');

        // Load policy
        const policy = await dashboardApi.getPolicy('', selectedAgentId);
        setAgentPolicy(policy);

        // Load saved tests
        const testsResponse = await dashboardApi.getTests(selectedAgentId);
        setSavedTests(testsResponse.tests);
      } catch (err) {
        setError('Failed to load agent data');
        console.error('Agent data load error:', err);
      } finally {
        setLoadingPolicy(false);
        setLoadingSavedTests(false);
      }
    };

    loadAgentData();
  }, [selectedAgentId]);

  const handleGenerateTests = async () => {
    if (!description.trim()) {
      setError('Please enter a test description');
      return;
    }

    if (!selectedAgentId) {
      setError('Please select an agent');
      return;
    }

    if (!agentPolicy) {
      setError('No policy found for selected agent');
      return;
    }

    setIsGenerating(true);
    setError('');
    setSuccess('');

    try {
      const request: GenerateTestsRequest = {
        agent_id: selectedAgentId,
        description: description.trim(),
        num_tests: numTests,
      };

      const response: GenerateTestsResponse = await dashboardApi.generateTests(request);
      setGeneratedTests(response.tests);
      setSuccess(`Generated ${response.generated_count} test scenarios successfully!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate tests');
      console.error('Test generation error:', err);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleSaveTest = async (test: TestScenario) => {
    try {
      await dashboardApi.saveTest(selectedAgentId, test);
      setSuccess('Test scenario saved successfully!');
      
      // Reload saved tests
      const testsResponse = await dashboardApi.getTests(selectedAgentId);
      setSavedTests(testsResponse.tests);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save test');
    }
  };

  const handleDeleteTest = async (testId: string) => {
    try {
      await dashboardApi.deleteTest(testId);
      setSuccess('Test scenario deleted successfully!');
      
      // Reload saved tests
      const testsResponse = await dashboardApi.getTests(selectedAgentId);
      setSavedTests(testsResponse.tests);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete test');
    }
  };

  const getEffectColor = (effect: string) => {
    switch (effect) {
      case 'allow':
        return 'bg-green-500/10 text-green-400 border-green-500/20';
      case 'deny':
        return 'bg-red-500/10 text-red-400 border-red-500/20';
      case 'require_approval':
        return 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20';
      case 'redact':
        return 'bg-blue-500/10 text-blue-400 border-blue-500/20';
      default:
        return 'bg-gray-500/10 text-gray-400 border-gray-500/20';
    }
  };

  const getEffectIcon = (effect: string) => {
    switch (effect) {
      case 'allow':
        return <CheckCircle className="w-4 h-4" />;
      case 'deny':
        return <X className="w-4 h-4" />;
      case 'require_approval':
        return <AlertTriangle className="w-4 h-4" />;
      case 'redact':
        return <Eye className="w-4 h-4" />;
      default:
        return <Target className="w-4 h-4" />;
    }
  };

  return (
    <DashboardLayout>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Page Header */}
        <div className="mb-8">
          <div className="flex items-start gap-6">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-600 via-blue-700 to-purple-600 flex items-center justify-center shadow-lg shadow-blue-500/25">
              <TestTube className="w-8 h-8 text-white" />
            </div>
            <div className="flex-1">
              <h1 className="text-4xl font-bold text-white mb-3 tracking-tight">Create Test Scenarios</h1>
              <p className="text-lg text-gray-300 leading-relaxed max-w-2xl">
                Generate AI-powered test scenarios to validate your agent policies
              </p>
            </div>
          </div>
        </div>

        {/* Agent Selection */}
        <div className="mb-8 bg-gray-900/50 backdrop-blur-sm border border-gray-800/50 rounded-2xl p-8">
          <div className="mb-6">
            <h2 className="text-2xl font-semibold text-white mb-2">Select Agent</h2>
            <p className="text-gray-300">
              Choose which agent's policy to test
            </p>
          </div>
          
          {loadingAgents ? (
            <div className="flex items-center justify-center py-12">
              <div className="flex items-center gap-3 text-gray-400">
                <Loader2 className="w-5 h-5 animate-spin" />
                <span className="text-lg">Loading agents...</span>
              </div>
            </div>
          ) : agents.length === 0 ? (
            <div className="text-center py-12">
              <div className="w-16 h-16 rounded-full bg-gray-800 flex items-center justify-center mx-auto mb-4">
                <TestTube className="w-8 h-8 text-gray-500" />
              </div>
              <h3 className="text-lg font-medium text-white mb-2">No agents found</h3>
              <p className="text-gray-400">
                Create an agent first
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {agents.map((agent) => (
                <button
                  key={agent.id}
                  onClick={() => setSelectedAgentId(agent.id)}
                  className={`group text-left p-6 rounded-xl border transition-all duration-200 hover:scale-[1.02] ${
                    selectedAgentId === agent.id
                      ? 'border-blue-500 bg-blue-500/10'
                      : 'border-gray-700/50 hover:border-gray-600 bg-gray-800/30'
                  }`}
                >
                  <div className="flex items-start gap-4">
                    <div className="w-12 h-12 rounded-xl bg-blue-500/10 flex items-center justify-center">
                      <TestTube className="w-6 h-6 text-blue-400" />
                    </div>
                    <div className="flex-1">
                      <h3 className="text-lg font-semibold text-white mb-1 group-hover:text-blue-400 transition-colors">
                        {agent.alias || agent.name}
                      </h3>
                      <p className="text-gray-400 text-sm font-mono truncate">{agent.id}</p>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}

          {selectedAgentId && agents.length > 0 && (
            <div className="mt-6 p-4 bg-blue-500/10 border border-blue-500/30 rounded-xl">
              <div className="flex items-center gap-3">
                <div className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                <span className="text-blue-300 font-medium">
                  Selected: {agents.find(a => a.id === selectedAgentId)?.alias || agents.find(a => a.id === selectedAgentId)?.name}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Policy Summary */}
        {selectedAgentId && (
          <div className="mb-8 bg-gray-900/50 backdrop-blur-sm border border-gray-800/50 rounded-2xl p-8">
            <div className="flex items-center justify-between mb-6">
              <div>
                <h2 className="text-2xl font-semibold text-white mb-2">Policy Summary</h2>
                <p className="text-gray-300">
                  Overview of the selected agent's policy
                </p>
              </div>
              <button
                onClick={() => setShowPolicyModal(true)}
                className="flex items-center gap-2 px-4 py-2 rounded-lg border border-gray-700 hover:bg-gray-800 text-gray-300 font-medium transition-colors"
              >
                <Eye className="w-4 h-4" />
                View Details
              </button>
            </div>

            {loadingPolicy ? (
              <div className="flex items-center justify-center py-8">
                <div className="flex items-center gap-3 text-gray-400">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Loading policy...</span>
                </div>
              </div>
            ) : agentPolicy ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div className="bg-gray-800/30 rounded-xl p-6">
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-10 h-10 rounded-lg bg-purple-500/10 flex items-center justify-center">
                      <Database className="w-5 h-5 text-purple-400" />
                    </div>
                    <div>
                      <h3 className="text-white font-semibold">Policy Name</h3>
                      <p className="text-gray-400 text-sm">Current active policy</p>
                    </div>
                  </div>
                  <p className="text-white font-medium">{agentPolicy.name}</p>
                </div>

                <div className="bg-gray-800/30 rounded-xl p-6">
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-10 h-10 rounded-lg bg-green-500/10 flex items-center justify-center">
                      <Target className="w-5 h-5 text-green-400" />
                    </div>
                    <div>
                      <h3 className="text-white font-semibold">Rules Count</h3>
                      <p className="text-gray-400 text-sm">Total policy rules</p>
                    </div>
                  </div>
                  <p className="text-white font-medium text-2xl">{agentPolicy.rules?.length || 0}</p>
                </div>

                <div className="bg-gray-800/30 rounded-xl p-6">
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center">
                      <CheckCircle className="w-5 h-5 text-blue-400" />
                    </div>
                    <div>
                      <h3 className="text-white font-semibold">Default Effect</h3>
                      <p className="text-gray-400 text-sm">When no rules match</p>
                    </div>
                  </div>
                  <span className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-sm font-medium border ${getEffectColor(agentPolicy.default_effect)}`}>
                    {getEffectIcon(agentPolicy.default_effect)}
                    {agentPolicy.default_effect.toUpperCase()}
                  </span>
                </div>
              </div>
            ) : (
              <div className="text-center py-8">
                <div className="w-16 h-16 rounded-full bg-gray-800 flex items-center justify-center mx-auto mb-4">
                  <AlertTriangle className="w-8 h-8 text-gray-500" />
                </div>
                <h3 className="text-lg font-medium text-white mb-2">No policy found</h3>
                <p className="text-gray-400">
                  This agent doesn't have an active policy
                </p>
              </div>
            )}
          </div>
        )}

        {/* Test Generation Form */}
        {selectedAgentId && agentPolicy && (
          <div className="mb-8 bg-gray-900/50 backdrop-blur-sm border border-gray-800/50 rounded-2xl p-8">
            <div className="mb-6">
              <h2 className="text-2xl font-semibold text-white mb-3">Generate Test Scenarios</h2>
              <p className="text-gray-300">
                Describe what you want to test and AI will generate scenarios
              </p>
            </div>
            
            <div className="space-y-6">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Test Description
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Example: Test payment limits, URL restrictions, and approval workflows..."
                  className="w-full bg-gray-800/50 border border-gray-700/50 text-white p-6 rounded-xl focus:border-blue-500/50 focus:outline-none focus:ring-2 focus:ring-blue-500/20 text-base leading-relaxed resize-none transition-all duration-200"
                  rows={4}
                  disabled={isGenerating}
                />
              </div>

              <div className="flex items-center gap-4">
                <label className="text-sm font-medium text-gray-300">Number of tests:</label>
                <select 
                  value={numTests}
                  onChange={(e) => setNumTests(parseInt(e.target.value))}
                  className="bg-gray-800/50 border border-gray-700/50 text-white px-4 py-2 rounded-lg focus:border-blue-500/50 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                  disabled={isGenerating}
                >
                  {[1,2,3,4,5,6,7,8,9,10].map(n => (
                    <option key={n} value={n}>{n} test{n > 1 ? 's' : ''}</option>
                  ))}
                </select>
              </div>

              <button
                onClick={handleGenerateTests}
                disabled={isGenerating || !description.trim()}
                className="w-full bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 disabled:from-gray-700 disabled:to-gray-700 disabled:cursor-not-allowed text-white px-8 py-4 rounded-xl font-semibold text-lg flex items-center justify-center gap-3 transition-all duration-200 hover:shadow-lg hover:shadow-blue-500/25"
              >
                {isGenerating ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    Generating Tests...
                  </>
                ) : (
                  <>
                    <Sparkles className="w-5 h-5" />
                    Generate {numTests} Test Scenario{numTests > 1 ? 's' : ''}
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Generated Tests */}
        {generatedTests.length > 0 && (
          <div className="mb-8 bg-gray-900/50 backdrop-blur-sm border border-gray-800/50 rounded-2xl p-8">
            <div className="mb-6">
              <h2 className="text-2xl font-semibold text-white mb-3">Generated Test Scenarios</h2>
              <p className="text-gray-300">
                Review and save the generated test scenarios
              </p>
            </div>
            
            <div className="space-y-4">
              {generatedTests.map((test, index) => (
                <div key={index} className="bg-gray-800/30 border border-gray-700/50 rounded-xl p-6">
                  <div className="flex items-start justify-between mb-4">
                    <div className="flex-1">
                      <div className="flex items-center gap-3 mb-2">
                        <h3 className="text-lg font-semibold text-white">{test.name}</h3>
                        <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium border ${getEffectColor(test.expected_effect)}`}>
                          {getEffectIcon(test.expected_effect)}
                          {test.expected_effect.toUpperCase()}
                        </span>
                        <span className="px-2 py-1 rounded-full text-xs font-medium bg-gray-700/50 text-gray-300 border border-gray-600">
                          {test.phase}
                        </span>
                      </div>
                      <p className="text-gray-300 mb-3">{test.description}</p>
                      {test.expected_reason && (
                        <p className="text-sm text-gray-400">
                          <span className="font-medium">Expected reason:</span> {test.expected_reason}
                        </p>
                      )}
                    </div>
                    <button
                      onClick={() => handleSaveTest(test)}
                      className="flex items-center gap-2 px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white font-medium transition-colors"
                    >
                      <Save className="w-4 h-4" />
                      Save
                    </button>
                  </div>
                  
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Saved Tests */}
        {selectedAgentId && (
          <div className="mb-8 bg-gray-900/50 backdrop-blur-sm border border-gray-800/50 rounded-2xl p-8">
            <div className="mb-6">
              <h2 className="text-2xl font-semibold text-white mb-3">Saved Test Scenarios</h2>
              <p className="text-gray-300">
                Previously saved test scenarios for this agent
              </p>
            </div>
            
            {loadingSavedTests ? (
              <div className="flex items-center justify-center py-8">
                <div className="flex items-center gap-3 text-gray-400">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Loading saved tests...</span>
                </div>
              </div>
            ) : savedTests.length > 0 ? (
              <div className="space-y-4">
                {savedTests.map((test) => (
                  <div key={test.id} className="bg-gray-800/30 border border-gray-700/50 rounded-xl p-6">
                    <div className="flex items-start justify-between mb-4">
                      <div className="flex-1">
                        <div className="flex items-center gap-3 mb-2">
                          <h3 className="text-lg font-semibold text-white">{test.name}</h3>
                          <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium border ${getEffectColor(test.expected_effect)}`}>
                            {getEffectIcon(test.expected_effect)}
                            {test.expected_effect.toUpperCase()}
                          </span>
                          <span className="px-2 py-1 rounded-full text-xs font-medium bg-gray-700/50 text-gray-300 border border-gray-600">
                            {test.phase}
                          </span>
                        </div>
                        <p className="text-gray-300 mb-3">{test.description}</p>
                        {test.expected_reason && (
                          <p className="text-sm text-gray-400 mb-2">
                            <span className="font-medium">Expected reason:</span> {test.expected_reason}
                          </p>
                        )}
                        {test.created_at && (
                          <div className="flex items-center gap-2 text-sm text-gray-500">
                            <Clock className="w-4 h-4" />
                            <span>Created {new Date(test.created_at).toLocaleDateString()}</span>
                          </div>
                        )}
                      </div>
                      <button
                        onClick={() => test.id && handleDeleteTest(test.id)}
                        className="flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-8">
                <div className="w-16 h-16 rounded-full bg-gray-800 flex items-center justify-center mx-auto mb-4">
                  <Database className="w-8 h-8 text-gray-500" />
                </div>
                <h3 className="text-lg font-medium text-white mb-2">No saved tests</h3>
                <p className="text-gray-400">
                  Generate and save test scenarios to see them here
                </p>
              </div>
            )}
          </div>
        )}

        {/* Error/Success Messages */}
        {error && (
          <div className="mb-8 bg-red-500/10 border border-red-500/30 text-red-400 px-6 py-4 rounded-xl flex items-center gap-2">
            <AlertTriangle className="w-5 h-5" />
            {error}
          </div>
        )}

        {success && (
          <div className="mb-8 bg-green-500/10 border border-green-500/30 text-green-400 px-6 py-4 rounded-xl flex items-center gap-2">
            <CheckCircle className="w-5 h-5" />
            {success}
          </div>
        )}

        {/* Policy Details Modal */}
        {showPolicyModal && agentPolicy && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="bg-gray-900 border border-gray-800 rounded-2xl max-w-4xl w-full max-h-[90vh] overflow-hidden">
              <div className="flex items-center justify-between p-6 border-b border-gray-800">
                <h2 className="text-2xl font-semibold text-white">Policy Details</h2>
                <button
                  onClick={() => setShowPolicyModal(false)}
                  className="p-2 rounded-lg hover:bg-gray-800 text-gray-400 hover:text-white transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              
              <div className="p-6 overflow-y-auto max-h-[calc(90vh-120px)]">
                <div className="space-y-6">
                  <div>
                    <h3 className="text-lg font-semibold text-white mb-2">Policy Information</h3>
                    <div className="bg-gray-800/30 rounded-lg p-4 space-y-2">
                      <div className="flex justify-between">
                        <span className="text-gray-400">Name:</span>
                        <span className="text-white">{agentPolicy.name}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-400">Policy ID:</span>
                        <span className="text-white font-mono text-sm">{agentPolicy.policy_id}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-400">Default Effect:</span>
                        <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium border ${getEffectColor(agentPolicy.default_effect)}`}>
                          {getEffectIcon(agentPolicy.default_effect)}
                          {agentPolicy.default_effect.toUpperCase()}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-400">Rules Count:</span>
                        <span className="text-white">{agentPolicy.rules?.length || 0}</span>
                      </div>
                    </div>
                  </div>

                  {agentPolicy.description && (
                    <div>
                      <h3 className="text-lg font-semibold text-white mb-2">Description</h3>
                      <p className="text-gray-300 bg-gray-800/30 rounded-lg p-4">{agentPolicy.description}</p>
                    </div>
                  )}

                  <div>
                    <h3 className="text-lg font-semibold text-white mb-2">Policy Rules</h3>
                    <div className="space-y-4">
                      {agentPolicy.rules?.map((rule, index) => (
                        <div key={rule.id} className="bg-gray-800/30 border border-gray-700/50 rounded-lg p-4">
                          <div className="flex items-start gap-3 mb-3">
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
                            </div>
                          </div>
                        </div>
                      )) || (
                        <p className="text-center text-gray-500 py-8">No rules defined - default effect will apply to all requests</p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
};

export default CreateTest;