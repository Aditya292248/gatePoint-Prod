import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import AdminTokenSetup, { type AdminAuthSession } from '../components/dashboard/AdminTokenSetup';
import GoogleSignInButton from '../components/auth/GoogleSignInButton';
import { googleSignInErrorMessage } from '../components/auth/googleSignInErrors';
import { useReturnTo } from '../components/auth/useReturnTo';
import { useAuth } from '../context/AuthContext';
import { LOGIN_PATH, safeReturnTo } from '../utils/returnTo';

const AuthPage: React.FC = () => {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = useReturnTo();
  const connectingApp = returnTo?.startsWith('/connect/') ?? false;
  // The gateway's Google callback comes back here with ?google_error=<code> when it signed no one in.
  const googleError = googleSignInErrorMessage(new URLSearchParams(location.search).get('google_error'));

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
      alternateSignIn={<GoogleSignInButton returnTo={returnTo} />}
      initialError={googleError}
    />
  );
};

export default AuthPage;
