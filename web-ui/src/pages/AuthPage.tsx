import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Location } from 'react-router-dom';
import AdminTokenSetup, { type AdminAuthSession } from '../components/dashboard/AdminTokenSetup';
import { useAuth } from '../context/AuthContext';

const AuthPage: React.FC = () => {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const fromPath = (location.state as { from?: Location } | undefined)?.from?.pathname;
  const destination = fromPath && fromPath !== '/dashboard' ? fromPath : '/dashboard';

  const handleAuthSuccess = (session: AdminAuthSession) => {
    setSession({
      sessionToken: session.sessionToken,
      tenantId: session.tenantId,
      tenantName: session.tenantName,
      email: session.email,
      name: session.name,
    });
    navigate(destination, { replace: true });
  };

  return <AdminTokenSetup onAuthSuccess={handleAuthSuccess} />;
};

export default AuthPage;
