import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { authApi } from '../services/authApi';
import { dashboardApi } from '../services/dashboardApi';
import { hasPortalSession } from '../utils/adminToken';
import { PORTAL_STORAGE_KEYS } from '../utils/portalStorage';

const isBrowser = typeof window !== 'undefined';

const getLocalStorageValue = (key: string) => {
  if (!isBrowser) {
    return '';
  }

  return window.localStorage.getItem(key) ?? '';
};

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
  refreshUser: () => Promise<void>;
  /** Ends the session on the gateway, then forgets it here. Rejects, changing nothing, if the gateway did not confirm. */
  signOut: () => Promise<void>;
  /** Forgets the session here without asking the gateway: only for when the gateway has already said there is none. */
  forgetSession: () => void;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const buildInitialUser = (): AuthUser | null => {
  const email = getLocalStorageValue(PORTAL_STORAGE_KEYS.email);
  const tenantId = getLocalStorageValue(PORTAL_STORAGE_KEYS.tenantId);
  const tenantName = getLocalStorageValue(PORTAL_STORAGE_KEYS.tenantName);
  const storedName = getLocalStorageValue(PORTAL_STORAGE_KEYS.userName);

  if (!email && !tenantId && !tenantName && !storedName) {
    return null;
  }

  const displayName = storedName || email || tenantName;

  if (!displayName) {
    return null;
  }

  return {
    email,
    tenantId,
    tenantName,
    displayName,
  };
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // The session cookie is HttpOnly; hasPortalSession() checks the companion gp_csrf cookie.
  const [signedIn, setSignedIn] = useState<boolean>(() => hasPortalSession());
  const [user, setUser] = useState<AuthUser | null>(() => buildInitialUser());
  const [loading, setLoading] = useState<boolean>(() => signedIn);

  const refreshUser = useCallback(async () => {
    const stillSignedIn = hasPortalSession();
    setSignedIn(stillSignedIn);

    if (!stillSignedIn) {
      setUser(null);
      setLoading(false);
      return;
    }

    setLoading(true);

    try {
      const metadata = await dashboardApi.getTenantMetadata();
      const updatedUser: AuthUser = {
        email: getLocalStorageValue(PORTAL_STORAGE_KEYS.email),
        tenantId: metadata.tenant.id,
        tenantName: metadata.tenant.name,
        displayName:
          getLocalStorageValue(PORTAL_STORAGE_KEYS.userName) ||
          getLocalStorageValue(PORTAL_STORAGE_KEYS.email) ||
          metadata.tenant.name,
      };

      setUser(updatedUser);

      if (isBrowser) {
        window.localStorage.setItem(PORTAL_STORAGE_KEYS.tenantId, metadata.tenant.id);
        window.localStorage.setItem(PORTAL_STORAGE_KEYS.tenantName, metadata.tenant.name);
      }
    } catch (error) {
      console.error('Failed to refresh user profile', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!signedIn) {
      setLoading(false);
      return;
    }

    void refreshUser();
  }, [signedIn, refreshUser]);

  const setSession = useCallback((session: AuthSession) => {
    setSignedIn(true);

    const displayName = session.name?.trim() || session.email;

    const nextUser: AuthUser = {
      email: session.email,
      tenantId: session.tenantId,
      tenantName: session.tenantName ?? '',
      displayName,
    };

    setUser(nextUser);
    setLoading(false);

    if (isBrowser) {
      window.localStorage.setItem(PORTAL_STORAGE_KEYS.tenantId, session.tenantId);
      window.localStorage.setItem(PORTAL_STORAGE_KEYS.tenantName, session.tenantName ?? '');
      window.localStorage.setItem(PORTAL_STORAGE_KEYS.email, session.email);

      if (session.name?.trim()) {
        window.localStorage.setItem(PORTAL_STORAGE_KEYS.userName, session.name.trim());
      } else {
        window.localStorage.removeItem(PORTAL_STORAGE_KEYS.userName);
      }
    }
  }, []);

  const forgetSession = useCallback(() => {
    setSignedIn(false);
    setUser(null);
    setLoading(false);

    if (isBrowser) {
      window.localStorage.removeItem(PORTAL_STORAGE_KEYS.tenantId);
      window.localStorage.removeItem(PORTAL_STORAGE_KEYS.tenantName);
      window.localStorage.removeItem(PORTAL_STORAGE_KEYS.email);
      window.localStorage.removeItem(PORTAL_STORAGE_KEYS.userName);
    }
  }, []);

  const signOut = useCallback(async () => {
    if (hasPortalSession()) {
      // Throws when the gateway did not confirm; the user then stays signed in here, as they are there.
      await authApi.logout();
    }

    forgetSession();
  }, [forgetSession]);

  const value = useMemo(
    () => ({
      isAuthenticated: signedIn,
      user,
      loading,
      setSession,
      refreshUser,
      signOut,
      forgetSession,
    }),
    [signedIn, user, loading, setSession, refreshUser, signOut, forgetSession],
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
