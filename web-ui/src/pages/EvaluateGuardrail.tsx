import React from 'react';
import { ClipboardCheck, Play, CheckCircle, XCircle } from 'lucide-react';
import DashboardLayout from '../components/layout/DashboardLayout';

const EvaluateGuardrail: React.FC = () => {
  return (
    <DashboardLayout>
      {/* Header */}
      <div className="bg-gray-900 border-b border-gray-800 px-6 py-8">
        <div className="max-w-7xl mx-auto">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center">
              <ClipboardCheck className="w-7 h-7 text-white" />
            </div>
            <div>
              <h1 className="text-3xl font-bold text-white">Evaluate Guardrail</h1>
              <p className="text-gray-400 mt-1">Test and validate your guardrails with sample inputs</p>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-6 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Test Input */}
          <div className="lg:col-span-2 bg-gray-900 border border-gray-800 rounded-xl p-6">
            <h2 className="text-xl font-semibold text-white mb-4">Test Input</h2>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Select Guardrail
                </label>
                <select className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-purple-500">
                  <option>Choose a guardrail to test...</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Test Message
                </label>
                <textarea
                  className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                  rows={6}
                  placeholder="Enter a test message to evaluate against your guardrail..."
                />
              </div>
              <button className="flex items-center gap-2 px-4 py-2 bg-purple-600 hover:bg-purple-700 rounded-lg text-white font-semibold transition-colors">
                <Play className="w-4 h-4" />
                Evaluate
              </button>
            </div>
          </div>

          {/* Results */}
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-6">
            <h2 className="text-xl font-semibold text-white mb-4">Results</h2>
            <div className="text-center py-12 text-gray-500">
              <ClipboardCheck className="w-16 h-16 mx-auto mb-4 opacity-20" />
              <p>No evaluation results</p>
              <p className="text-sm">Run a test to see results here</p>
            </div>
          </div>
        </div>

        {/* Recent Evaluations */}
        <div className="mt-8 bg-gray-900 border border-gray-800 rounded-xl p-6">
          <h2 className="text-xl font-semibold text-white mb-4">Recent Evaluations</h2>
          <div className="text-center py-12 text-gray-500">
            <div className="flex justify-center gap-4 mb-4">
              <CheckCircle className="w-8 h-8 text-green-400 opacity-20" />
              <XCircle className="w-8 h-8 text-red-400 opacity-20" />
            </div>
            <p>No evaluations yet</p>
            <p className="text-sm">Start testing your guardrails above</p>
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
};

export default EvaluateGuardrail;
