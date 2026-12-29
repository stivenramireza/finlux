'use client';

import { useEffect, useState } from 'react';
import { getSession, type HarnessSession } from './auth';
import { isAmplifyConfigured } from './client';

export type SessionStatus =
  | 'undetermined'
  | 'unauthenticated'
  | 'authenticated';

export function useAmplifySession() {
  const [status, setStatus] = useState<SessionStatus>(() =>
    isAmplifyConfigured() ? 'undetermined' : 'unauthenticated',
  );
  const [session, setSession] = useState<HarnessSession | null>(null);

  // Creating the client on `/` is what completes the Google redirect.
  useEffect(() => {
    if (!isAmplifyConfigured()) return;
    let active = true;
    getSession()
      .then((current) => {
        if (!active) return;
        setSession(current);
        setStatus(current ? 'authenticated' : 'unauthenticated');
      })
      .catch(() => {
        if (active) setStatus('unauthenticated');
      });
    return () => {
      active = false;
    };
  }, []);

  return { status, session };
}
