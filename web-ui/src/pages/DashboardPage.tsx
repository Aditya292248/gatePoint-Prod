import React from 'react';
import { Navigate } from 'react-router-dom';
import { useReturnTo } from '../components/auth/useReturnTo';
import { useAuth } from '../context/AuthContext';
import AuthPage from './AuthPage';

const DashboardPage: React.FC = () => {
  const { isAuthenticated, loading } = useAuth();
  const returnTo = useReturnTo();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gp-background text-gray-300">
        <div className="text-center">
          <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-gp-muted/70 border-t-gp-primary" />
          <p className="text-sm text-gray-400">Checking your session…</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthPage />;
  }

  return <Navigate to={returnTo ?? '/overview'} replace />;
};

export default DashboardPage;
