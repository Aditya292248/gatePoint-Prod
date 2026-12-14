import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { authApi } from '../services/authApi';
import { dashboardApi } from '../services/dashboardApi';
import { hasPortalSession } from '../utils/adminToken';
import { PORTAL_STORAGE_KEYS } from '../utils/portalStorage';

const stored = (key: keyof typeof PORTAL_STORAGE_KEYS) => window.localStorage.getItem(PORTAL_STORAGE_KEYS[key]) ?? '';

export type AuthSession = {
  tenantId: string;
  tenantName?: string | null;
  email: string;
  name?: string | null;
};

export type AuthUser = {
  email: string;
  tenantId: string;
  tenantName: string;
  displayName: string;
};

type AuthContextValue = {
  isAuthenticated: boolean;
  user: AuthUser | null;
  loading: boolean;
  setSession: (session: AuthSession) => void;
  /** Ends the session on the gateway, then forgets it here. Rejects, changing nothing, if the gateway did not confirm. */
  signOut: () => Promise<void>;
  /** Forgets the session here without asking the gateway: only for when the gateway has already said there is none. */
  forgetSession: () => void;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

/** The user remembered from the last sign-in, shown until the gateway confirms the session. */
const rememberedUser = (): AuthUser | null => {
  const displayName = stored('userName') || stored('email') || stored('tenantName');
  if (!displayName) return null;
  return { email: stored('email'), tenantId: stored('tenantId'), tenantName: stored('tenantName'), displayName };
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // The session cookie is HttpOnly; hasPortalSession() checks the companion gp_csrf cookie.
  const [signedIn, setSignedIn] = useState<boolean>(() => hasPortalSession());
  const [user, setUser] = useState<AuthUser | null>(rememberedUser);
  const [loading, setLoading] = useState<boolean>(signedIn);

  useEffect(() => {
    if (!signedIn) return;
    if (!hasPortalSession()) {
      setSignedIn(false);
      setUser(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    dashboardApi
      .getTenantMetadata()
      .then(({ tenant }) => {
        setUser({
          email: stored('email'),
          tenantId: tenant.id,
          tenantName: tenant.name,
          displayName: stored('userName') || stored('email') || tenant.name,
        });
        window.localStorage.setItem(PORTAL_STORAGE_KEYS.tenantId, tenant.id);
        window.localStorage.setItem(PORTAL_STORAGE_KEYS.tenantName, tenant.name);
      })
      .catch((error: unknown) => console.error('Failed to refresh user profile', error))
      .finally(() => setLoading(false));
  }, [signedIn]);

  const setSession = useCallback((session: AuthSession) => {
    const name = session.name?.trim();
    setSignedIn(true);
    setUser({
      email: session.email,
      tenantId: session.tenantId,
      tenantName: session.tenantName ?? '',
      displayName: name || session.email,
    });
    setLoading(false);

    window.localStorage.setItem(PORTAL_STORAGE_KEYS.tenantId, session.tenantId);
    window.localStorage.setItem(PORTAL_STORAGE_KEYS.tenantName, session.tenantName ?? '');
    window.localStorage.setItem(PORTAL_STORAGE_KEYS.email, session.email);
    if (name) window.localStorage.setItem(PORTAL_STORAGE_KEYS.userName, name);
    else window.localStorage.removeItem(PORTAL_STORAGE_KEYS.userName);
  }, []);

  const forgetSession = useCallback(() => {
    setSignedIn(false);
    setUser(null);
    setLoading(false);
    for (const key of Object.values(PORTAL_STORAGE_KEYS)) window.localStorage.removeItem(key);
  }, []);

  const signOut = useCallback(async () => {
    if (hasPortalSession()) {
      // Throws when the gateway did not confirm; the user then stays signed in here, as they are there.
      await authApi.logout();
    }

    forgetSession();
  }, [forgetSession]);

  const value = useMemo(
    () => ({ isAuthenticated: signedIn, user, loading, setSession, signOut, forgetSession }),
    [signedIn, user, loading, setSession, signOut, forgetSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }

  return context;
};
