import React from 'react';
import { useAuth } from '../context/AuthContext';
import AgentsOverview from './AgentsOverview';
import AuthPage from './AuthPage';

const DashboardPage: React.FC = () => {
  const { isAuthenticated, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-950 text-gray-300">
        <div className="text-center">
          <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-gray-700 border-t-gray-400" />
          <p className="text-sm text-gray-400">Checking your session…</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthPage />;
  }

  return <AgentsOverview />;
};

export default DashboardPage;
