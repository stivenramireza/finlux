'use client';

import { useAuth } from '@/lib/auth/auth-provider';
import { ChatShell } from '@/components/chat/chat-shell';
import { AuthScreen } from './auth-screen';
import { LoadingCard } from './loading-card';
import { LogoutButton } from './logout-button';

export function AuthGate() {
  const { status } = useAuth();

  if (status === 'undetermined') {
    return <LoadingCard />;
  }

  if (status === 'unauthenticated') {
    return <AuthScreen />;
  }

  return <ChatShell headerAction={<LogoutButton />} />;
}
