import React, { useState } from 'react';
import { setAdminTokenCookie } from '../../utils/adminToken';

const AdminTokenSetup = ({ onTokenSet }) => {
  const [token, setToken] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!token.trim()) return;

    setIsSubmitting(true);
    
    // Store token in cookie for future sessions
    setAdminTokenCookie(token.trim());
    
    // Notify parent component
    onTokenSet(token.trim());
    
    setIsSubmitting(false);
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white flex items-center justify-center">
      <div className="max-w-md w-full bg-gray-900 border border-gray-800 rounded-xl p-8">
        <div className="text-center mb-6">
          <h2 className="text-2xl font-bold text-white mb-2">Admin Access Required</h2>
          <p className="text-gray-400">Enter your root admin token to access the dashboard</p>
        </div>
        
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="token" className="block text-sm font-medium text-gray-300 mb-2">
              Root Admin Token
            </label>
            <input
              type="password"
              id="token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Enter your admin token..."
              className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
              required
            />
          </div>
          
          <button
            type="submit"
            disabled={isSubmitting || !token.trim()}
            className="w-full px-4 py-3 bg-purple-600 hover:bg-purple-700 disabled:bg-gray-700 disabled:cursor-not-allowed rounded-lg text-white font-semibold transition-colors"
          >
            {isSubmitting ? 'Connecting...' : 'Access Dashboard'}
          </button>
        </form>
        
        <div className="mt-6 text-center">
          <p className="text-xs text-gray-500">
            Don't have an admin token? Run{' '}
            <code className="bg-gray-800 px-2 py-1 rounded text-purple-400">
              node scripts/generate-admin-token.js
            </code>
            {' '}in the gateway directory
          </p>
        </div>
      </div>
    </div>
  );
};

export default AdminTokenSetup;
