import React from 'react';
import { FileText, Plus, Play, CheckCircle, Settings } from 'lucide-react';
import DashboardLayout from '../components/layout/DashboardLayout';

const CreateTest: React.FC = () => {
  return (
    <DashboardLayout>
      {/* Header */}
      <div className="bg-gray-900 border-b border-gray-800 px-6 py-8">
        <div className="max-w-7xl mx-auto">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center">
              <FileText className="w-7 h-7 text-white" />
            </div>
            <div>
              <h1 className="text-3xl font-bold text-white">Create Test</h1>
              <p className="text-gray-400 mt-1">Build comprehensive test cases for your AI applications</p>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-6 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Test Builder */}
          <div className="lg:col-span-2 bg-gray-900 border border-gray-800 rounded-xl p-6">
            <h2 className="text-xl font-semibold text-white mb-4">Test Builder</h2>
            <div className="space-y-6">
              {/* Test Name */}
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Test Name
                </label>
                <input
                  type="text"
                  className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                  placeholder="Enter test case name..."
                />
              </div>

              {/* Test Type */}
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Test Type
                </label>
                <select className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-purple-500">
                  <option>Functional Test</option>
                  <option>Security Test</option>
                  <option>Performance Test</option>
                  <option>Integration Test</option>
                </select>
              </div>

              {/* Test Input */}
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Test Input
                </label>
                <textarea
                  className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                  rows={4}
                  placeholder="Enter test input data..."
                />
              </div>

              {/* Expected Output */}
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Expected Output
                </label>
                <textarea
                  className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                  rows={4}
                  placeholder="Enter expected output or behavior..."
                />
              </div>

              {/* Actions */}
              <div className="flex gap-3">
                <button className="flex items-center gap-2 px-4 py-2 bg-purple-600 hover:bg-purple-700 rounded-lg text-white font-semibold transition-colors">
                  <Plus className="w-4 h-4" />
                  Create Test
                </button>
                <button className="flex items-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-white font-semibold transition-colors">
                  <Play className="w-4 h-4" />
                  Run Test
                </button>
              </div>
            </div>
          </div>

          {/* Test Templates */}
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-6">
            <h2 className="text-xl font-semibold text-white mb-4">Test Templates</h2>
            <div className="space-y-3">
              <div className="p-3 bg-gray-800 rounded-lg border border-gray-700 cursor-pointer hover:border-purple-500 transition-colors">
                <div className="flex items-center gap-2 mb-2">
                  <CheckCircle className="w-4 h-4 text-green-400" />
                  <span className="text-sm font-semibold text-white">Happy Path</span>
                </div>
                <p className="text-xs text-gray-400">Test normal user workflows</p>
              </div>

              <div className="p-3 bg-gray-800 rounded-lg border border-gray-700 cursor-pointer hover:border-purple-500 transition-colors">
                <div className="flex items-center gap-2 mb-2">
                  <Settings className="w-4 h-4 text-yellow-400" />
                  <span className="text-sm font-semibold text-white">Edge Cases</span>
                </div>
                <p className="text-xs text-gray-400">Test boundary conditions</p>
              </div>

              <div className="p-3 bg-gray-800 rounded-lg border border-gray-700 cursor-pointer hover:border-purple-500 transition-colors">
                <div className="flex items-center gap-2 mb-2">
                  <FileText className="w-4 h-4 text-red-400" />
                  <span className="text-sm font-semibold text-white">Error Handling</span>
                </div>
                <p className="text-xs text-gray-400">Test error scenarios</p>
              </div>
            </div>
          </div>
        </div>

        {/* Test Suite */}
        <div className="mt-8 bg-gray-900 border border-gray-800 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-xl font-semibold text-white">Test Suite</h2>
            <button className="flex items-center gap-2 px-3 py-2 bg-purple-600 hover:bg-purple-700 rounded-lg text-white text-sm font-semibold transition-colors">
              <Play className="w-4 h-4" />
              Run All Tests
            </button>
          </div>
          
          <div className="text-center py-12 text-gray-500">
            <FileText className="w-16 h-16 mx-auto mb-4 opacity-20" />
            <p>No tests created yet</p>
            <p className="text-sm">Start building your test cases above</p>
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
};

export default CreateTest;
