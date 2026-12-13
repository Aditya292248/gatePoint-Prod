// "Continue with Google": a full-page navigation to the gateway's /v1/portal/google/start, which
// sends the browser to Google and back, signed in (gp_session + gp_csrf cookies), to `returnTo`.
// The gateway checks returnTo again and refuses anything but a same-origin relative path.
import React, { useEffect, useState } from 'react';

import { authApi } from '../../services/authApi';
import { goTo } from '../../utils/browserNavigation';
import { PORTAL_STORAGE_KEYS } from '../../utils/portalStorage';

const GoogleMark: React.FC = () => (
  <svg aria-hidden="true" viewBox="0 0 18 18" className="h-[18px] w-[18px] shrink-0">
    <path
      fill="#4285F4"
      d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
    />
    <path
      fill="#34A853"
      d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
    />
    <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z" />
    <path
      fill="#EA4335"
      d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
    />
  </svg>
);

type GoogleSignInButtonProps = {
  /** Where to land after signing in; dropped when it is not a safe same-origin path. */
  returnTo?: string;
  className?: string;
};

// What a password sign-in stored about the previous user. A Google sign-in comes back as a page
// load with only the session cookies, so stale values would otherwise label the new session.
const STORED_IDENTITY_KEYS = [
  PORTAL_STORAGE_KEYS.tenantId,
  PORTAL_STORAGE_KEYS.tenantName,
  PORTAL_STORAGE_KEYS.email,
  PORTAL_STORAGE_KEYS.userName,
];

const GoogleSignInButton: React.FC<GoogleSignInButtonProps> = ({ returnTo, className }) => {
  const [leaving, setLeaving] = useState(false);

  // Back from Google can restore this page from the back-forward cache, button still disabled.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setLeaving(false);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const start = () => {
    setLeaving(true);
    try {
      for (const key of STORED_IDENTITY_KEYS) window.localStorage.removeItem(key);
    } catch {
      // Storage can be unavailable (private mode); nothing stale to clear then.
    }
    goTo(authApi.googleSignInUrl(returnTo));
  };

  return (
    <button
      type="button"
      onClick={start}
      disabled={leaving}
      className={
        className ??
        'inline-flex w-full items-center justify-center gap-3 rounded-xl border border-gp-muted/60 bg-white px-4 py-3 font-semibold text-[#1f1f1f] transition-all hover:-translate-y-0.5 hover:bg-[#f3f4f6] disabled:translate-y-0 disabled:cursor-wait disabled:opacity-70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#6ce5e8]'
      }
    >
      <GoogleMark />
      {leaving ? 'Opening Google…' : 'Continue with Google'}
    </button>
  );
};

export default GoogleSignInButton;
