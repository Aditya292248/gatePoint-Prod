import React from 'react';
import { Shield, Plus } from 'lucide-react';
import DashboardLayout from '../components/layout/DashboardLayout';

const CreateGuardrail: React.FC = () => {
  return (
    <DashboardLayout>
      {/* Header */}
      <div className="bg-gray-900 border-b border-gray-800 px-6 py-8">
        <div className="max-w-7xl mx-auto">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center">
              <Shield className="w-7 h-7 text-white" />
            </div>
            <div>
              <h1 className="text-3xl font-bold text-white">Create Guardrail</h1>
              <p className="text-gray-400 mt-1">Define new security policies and guardrails</p>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-6 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* Quick Start */}
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-6">
            <div className="flex items-center gap-3 mb-4">
              <Plus className="w-6 h-6 text-purple-400" />
              <h2 className="text-xl font-semibold text-white">Quick Start</h2>
            </div>
            <p className="text-gray-400 mb-6">
              Create a new guardrail to protect your AI applications from harmful outputs and ensure compliance.
            </p>
            <button className="px-4 py-2 bg-purple-600 hover:bg-purple-700 rounded-lg text-white font-semibold transition-colors">
              Start Creating
            </button>
          </div>

          {/* Templates */}
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-6">
            <h2 className="text-xl font-semibold text-white mb-4">Templates</h2>
            <div className="space-y-3">
              <div className="p-3 bg-gray-800 rounded-lg border border-gray-700">
                <h3 className="text-sm font-semibold text-white">Content Filter</h3>
                <p className="text-xs text-gray-400">Block inappropriate or harmful content</p>
              </div>
              <div className="p-3 bg-gray-800 rounded-lg border border-gray-700">
                <h3 className="text-sm font-semibold text-white">Data Privacy</h3>
                <p className="text-xs text-gray-400">Protect sensitive information and PII</p>
              </div>
              <div className="p-3 bg-gray-800 rounded-lg border border-gray-700">
                <h3 className="text-sm font-semibold text-white">Compliance</h3>
                <p className="text-xs text-gray-400">Ensure regulatory compliance (GDPR, HIPAA)</p>
              </div>
            </div>
          </div>
        </div>

        {/* Recent Guardrails */}
        <div className="mt-8 bg-gray-900 border border-gray-800 rounded-xl p-6">
          <h2 className="text-xl font-semibold text-white mb-4">Recent Guardrails</h2>
          <div className="text-center py-12 text-gray-500">
            <Shield className="w-16 h-16 mx-auto mb-4 opacity-20" />
            <p>No guardrails created yet</p>
            <p className="text-sm">Start by creating your first guardrail above</p>
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
};

export default CreateGuardrail;
