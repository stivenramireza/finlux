'use client';

import { ChatShell } from '@/components/chat/chat-shell';
import { useAmplifySession } from '@/lib/amplify-auth/use-session';
import { AuthScreen } from './auth-screen';
import { LoadingCard } from './loading-card';
import { LogoutButton } from './logout-button';

export function AuthGate() {
  const { status } = useAmplifySession();

  if (status === 'undetermined') {
    return <LoadingCard />;
  }

  if (status === 'unauthenticated') {
    return <AuthScreen />;
  }

  return <ChatShell headerAction={<LogoutButton />} />;
}
