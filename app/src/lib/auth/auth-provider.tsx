'use client';

/**
 * AuthProvider — single source of truth for auth state, backed by the Amplify
 * session (Google sign-in). The SDK owns session persistence; this provider
 * never stores the JWT, it asks for it right before each request.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import {
  getAccessToken,
  getSession,
  signOut,
  type HarnessSession,
} from '@/lib/amplify-auth/auth';
import { isAmplifyConfigured } from '@/lib/amplify-auth/client';
import { getApiBaseUrl } from './config';
import { AuthApiClient } from './api-client';
import type { PublicUser } from './types';

export type AuthStatus = 'undetermined' | 'authenticated' | 'unauthenticated';

export interface AuthContextValue {
  status: AuthStatus;
  user: PublicUser | null;
  logout(): Promise<void>;
  getToken(): Promise<string | null>;
  /** Shared API client: `authedFetch` attaches the Bearer token. */
  getApiClient(): AuthApiClient;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function toPublicUser(session: HarnessSession): PublicUser {
  return {
    id: session.userId,
    email: session.email ?? '',
    displayName: session.name ?? null,
    // The session read does not expose these.
    createdAt: '',
    updatedAt: '',
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>(() =>
    isAmplifyConfigured() ? 'undetermined' : 'unauthenticated',
  );
  const [user, setUser] = useState<PublicUser | null>(null);

  const applySession = useCallback((session: HarnessSession | null) => {
    setUser(session ? toPublicUser(session) : null);
    setStatus(session ? 'authenticated' : 'unauthenticated');
  }, []);

  // Creating the client on `/` is also what completes the Google redirect.
  useEffect(() => {
    if (!isAmplifyConfigured()) return;
    getSession()
      .then(applySession)
      .catch(() => applySession(null));
  }, [applySession]);

  const logout = useCallback(async () => {
    try {
      await signOut();
    } finally {
      applySession(null);
    }
  }, [applySession]);

  const getToken = useCallback(() => getAccessToken(), []);

  const api = useMemo(() => {
    let client: AuthApiClient | null = null;
    return () => {
      client ??= new AuthApiClient({
        baseUrl: getApiBaseUrl(),
        getToken: getAccessToken,
        // A 401 only signs out the UI if the Amplify session is really gone,
        // so an API that rejects the token does not cause a logout loop.
        onUnauthorized: () => {
          getSession()
            .then(applySession)
            .catch(() => applySession(null));
        },
      });
      return client;
    };
  }, [applySession]);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, logout, getToken, getApiClient: api }),
    [status, user, logout, getToken, api],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Consumes the auth context. Throws if used outside an `AuthProvider`. */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
