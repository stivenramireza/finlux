'use client';

import { useState } from 'react';
import { signInWithGoogle } from '@/lib/amplify-auth/auth';
import { AuthBrand } from './auth-brand';

export function AuthScreen() {
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleGoogle() {
    setError(null);
    setIsRedirecting(true);
    try {
      await signInWithGoogle(`${window.location.origin}/`);
    } catch {
      setIsRedirecting(false);
      setError('No se pudo iniciar sesión con Google. Inténtalo de nuevo.');
    }
  }

  return (
    <main className="flex flex-1 items-stretch justify-center p-4 sm:p-6">
      <div className="border-brand/60 bg-background flex h-full max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col overflow-y-auto rounded-2xl border px-6 py-8 shadow-sm sm:max-h-[calc(100dvh-3rem)] sm:px-8 sm:py-10">
        <div className="flex flex-col gap-8">
          <AuthBrand />

          <button
            type="button"
            onClick={handleGoogle}
            disabled={isRedirecting}
            aria-busy={isRedirecting}
            className="bg-brand text-brand-foreground focus-visible:ring-brand focus-visible:ring-offset-background w-full rounded-full px-5 py-2.5 text-sm font-semibold transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none disabled:opacity-70 sm:text-base"
          >
            {isRedirecting ? 'Redirigiendo…' : 'Continuar con Google'}
          </button>

          <p
            role="alert"
            className="text-brand text-center text-sm font-medium"
          >
            {error}
          </p>
        </div>
      </div>
    </main>
  );
}
