'use client';

import { signOut } from '@/lib/amplify-auth/auth';

export function LogoutButton() {
  async function handleLogout() {
    try {
      await signOut();
    } finally {
      // Reload so the UI reflects what the server says.
      window.location.assign('/');
    }
  }

  return (
    <button
      type="button"
      onClick={handleLogout}
      className="border-brand/60 text-foreground hover:bg-brand-tint focus-visible:ring-brand focus-visible:ring-offset-background shrink-0 rounded-full border px-4 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
    >
      Log out
    </button>
  );
}
