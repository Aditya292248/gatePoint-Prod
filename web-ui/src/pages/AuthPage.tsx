import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import AdminTokenSetup, { type AdminAuthSession } from '../components/dashboard/AdminTokenSetup';
import GoogleSignInButton from '../components/auth/GoogleSignInButton';
import { googleSignInErrorMessage } from '../components/auth/googleSignInErrors';
import { useReturnTo } from '../components/auth/useReturnTo';
import { useAuth } from '../context/AuthContext';
import {
  forgetSignupInvitation,
  rememberSignupInvitation,
  rememberedSignupInvitation,
  signupInvitationFromHash,
} from '../services/authApi';
import { LOGIN_PATH, safeReturnTo } from '../utils/returnTo';

const AuthPage: React.FC = () => {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const returnTo = useReturnTo();
  const connectingApp = returnTo?.startsWith('/connect/') ?? false;
  // The gateway's Google callback comes back here with ?google_error=<code> when it signed no one in.
  // Read once, then dropped from the URL so a reload does not show it again.
  const [googleError] = useState(() => googleSignInErrorMessage(params.get('google_error')));
  // An invitation link from the operator (<web app>/dashboard#signup_invite=...&email=...): opens on
  // sign-up with the address filled in. Dropped from the address bar and history, like the demo's
  // invitation, and kept for this tab (sessionStorage) so a reload still has it.
  const [signupInvitation] = useState(
    () => signupInvitationFromHash(window.location.hash) ?? rememberedSignupInvitation(),
  );
  useEffect(() => {
    const fromLink = signupInvitationFromHash(window.location.hash);
    if (!fromLink) return;
    rememberSignupInvitation(fromLink);
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
  }, []);
  useEffect(() => {
    if (!params.has('google_error')) return;
    const next = new URLSearchParams(params);
    next.delete('google_error');
    setParams(next, { replace: true });
  }, [params, setParams]);

  const handleAuthSuccess = (session: AdminAuthSession) => {
    // Used by this sign-up, or not needed by someone who signed in.
    forgetSignupInvitation();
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
      signupInvitation={signupInvitation}
    />
  );
};

export default AuthPage;
