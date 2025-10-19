import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { authApi } from '../services/authApi';
import { dashboardApi } from '../services/dashboardApi';
import {
  clearAdminTokenCookie,
  getAdminTokenCookie,
  refreshAdminTokenCookie,
} from '../utils/adminToken';

const isBrowser = typeof window !== 'undefined';

const getLocalStorageValue = (key: string) => {
  if (!isBrowser) {
    return '';
  }

  return window.localStorage.getItem(key) ?? '';
};

export type AuthSession = {
  sessionToken: string;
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
  token: string;
  user: AuthUser | null;
  loading: boolean;
  setSession: (session: AuthSession) => void;
  refreshUser: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const buildInitialUser = (): AuthUser | null => {
  const email = getLocalStorageValue('conduit.portalEmail');
  const tenantId = getLocalStorageValue('conduit.portalTenantId');
  const tenantName = getLocalStorageValue('conduit.portalTenantName');
  const storedName = getLocalStorageValue('conduit.portalUserName');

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
  const [token, setToken] = useState<string>(() => getAdminTokenCookie());
  const [user, setUser] = useState<AuthUser | null>(() => buildInitialUser());
  const [loading, setLoading] = useState<boolean>(() => token.length > 0);

  const refreshUser = useCallback(async () => {
    const refreshedToken = refreshAdminTokenCookie();
    setToken(refreshedToken);

    if (!refreshedToken) {
      setUser(null);
      setLoading(false);
      return;
    }

    setLoading(true);

    try {
      const metadata = await dashboardApi.getTenantMetadata();
      const updatedUser: AuthUser = {
        email: getLocalStorageValue('conduit.portalEmail'),
        tenantId: metadata.tenant.id,
        tenantName: metadata.tenant.name,
        displayName:
          getLocalStorageValue('conduit.portalUserName') ||
          getLocalStorageValue('conduit.portalEmail') ||
          metadata.tenant.name,
      };

      setUser(updatedUser);

      if (isBrowser) {
        window.localStorage.setItem('conduit.portalTenantId', metadata.tenant.id);
        window.localStorage.setItem('conduit.portalTenantName', metadata.tenant.name);
      }
    } catch (error) {
      console.error('Failed to refresh user profile', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }

    void refreshUser();
  }, [token, refreshUser]);

  const setSession = useCallback((session: AuthSession) => {
    setToken(session.sessionToken);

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
      window.localStorage.setItem('conduit.portalTenantId', session.tenantId);
      window.localStorage.setItem('conduit.portalTenantName', session.tenantName ?? '');
      window.localStorage.setItem('conduit.portalEmail', session.email);

      if (session.name?.trim()) {
        window.localStorage.setItem('conduit.portalUserName', session.name.trim());
      } else {
        window.localStorage.removeItem('conduit.portalUserName');
      }
    }
  }, []);

  const signOut = useCallback(async () => {
    const currentToken = getAdminTokenCookie();

    try {
      if (currentToken) {
        await authApi.logout(currentToken);
      }
    } catch (error) {
      console.error('Failed to sign out', error);
    } finally {
      clearAdminTokenCookie();
      setToken('');
      setUser(null);
      setLoading(false);

      if (isBrowser) {
        window.localStorage.removeItem('conduit.portalTenantId');
        window.localStorage.removeItem('conduit.portalTenantName');
        window.localStorage.removeItem('conduit.portalEmail');
        window.localStorage.removeItem('conduit.portalUserName');
      }
    }
  }, []);

  const value = useMemo(
    () => ({
      isAuthenticated: token.length > 0,
      token,
      user,
      loading,
      setSession,
      refreshUser,
      signOut,
    }),
    [token, user, loading, setSession, refreshUser, signOut],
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
