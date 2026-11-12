import React from 'react';
import { useNavigate } from 'react-router-dom';
import AdminTokenSetup, { type AdminAuthSession } from '../components/dashboard/AdminTokenSetup';
import { useReturnTo } from '../components/auth/useReturnTo';
import { useAuth } from '../context/AuthContext';
import { LOGIN_PATH, safeReturnTo } from '../utils/returnTo';

const AuthPage: React.FC = () => {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const returnTo = useReturnTo();
  const connectingApp = returnTo?.startsWith('/connect/') ?? false;

  const handleAuthSuccess = (session: AdminAuthSession) => {
    setSession({
      tenantId: session.tenantId,
      tenantName: session.tenantName,
      email: session.email,
      name: session.name,
    });
    // The gateway echoes return_to only when it passed the same checks; checked again here.
    navigate(safeReturnTo(session.returnTo) ?? LOGIN_PATH, { replace: true });
  };

  return (
    <AdminTokenSetup
      onAuthSuccess={handleAuthSuccess}
      returnTo={returnTo}
      notice={connectingApp ? 'Sign in, or create a workspace, to finish connecting your app.' : undefined}
    />
  );
};

export default AuthPage;
