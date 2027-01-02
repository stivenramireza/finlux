/**
 * v2 auth operations (spec amplify-auth-cognito, Frontend tasks 8–9).
 *
 * Google sign-in, session/token read, and sign-out over the Amplify client SDK.
 * Functional harness only — see client.ts. Never logs the JWT or secrets.
 */
import { getAmplifyClient } from './client';

export interface HarnessSession {
  /** Canonical Finlux user id (JWT `sub` = Data API `auth.uid()`). */
  userId: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
}

/**
 * Start Google sign-in. Redirects the browser to Google's consent screen; on
 * success the backend sets the session cookie and returns to `callbackURL`.
 * `callbackURL` must be an origin the backend trusts (its own hosted URLs, or a
 * `trustedOrigins` entry such as the local dev server).
 */
export async function signInWithGoogle(callbackURL: string): Promise<void> {
  const backend = getAmplifyClient();
  const { data, error } = await backend.auth.signIn.social({
    provider: 'google',
    callbackURL,
  });
  if (error) {
    throw new Error(error.message ?? 'Could not start Google sign-in.');
  }
  // The SDK returns the provider authorize URL; send the browser there.
  const url = (data as { url?: string } | null)?.url;
  if (url) {
    window.location.assign(url);
  }
}

/** Read the current session (null when signed out). */
export async function getSession(): Promise<HarnessSession | null> {
  const backend = getAmplifyClient();
  const { data } = await backend.auth.getSession();
  const user = data?.session?.user;
  if (!user) return null;
  return {
    userId: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    name: user.name,
  };
}

/**
 * Sign out: end the session server-side AND discard the client session.
 * Discarding only the client token would leave the 7-day cookie alive.
 */
export async function signOut(): Promise<void> {
  const backend = getAmplifyClient();
  await backend.auth.signOut();
}

/**
 * Fresh JWT for `Authorization: Bearer`. Call it right before each request:
 * it lasts 15 minutes. Returns null when there is no token. Never log it.
 */
export async function getAccessToken(): Promise<string | null> {
  const backend = getAmplifyClient();
  const { data, error } = await backend.auth.token();
  if (error) {
    throw new Error(error.message ?? 'Could not get the access token.');
  }
  return data?.token ?? null;
}
