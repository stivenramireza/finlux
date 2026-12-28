"use client";

/**
 * v2 auth harness page (spec amplify-auth-cognito, Frontend tasks 8–10).
 *
 * A MINIMAL, functional sign-in/out screen to prove the Google identity flow
 * end to end against the preview backend. Deliberately NOT the final UI — the
 * branded sign-in screen and app-wide session wiring are spec 4
 * (frontend-v2-rewire). Isolated route: it does not touch the v1 home route
 * (`/`) or the v1 auth stack.
 *
 * Flow: "Continue with Google" → redirect to Google → backend callback sets the
 * 7-day cookie → returns here → we read the session (the SDK exchanges the
 * cookie for a 15-min JWT). Sign-out ends the session server-side and clears
 * the client. Never logs the JWT.
 */
import { useCallback, useEffect, useState } from "react";
import {
  getSession,
  signInWithGoogle,
  signOut,
  type HarnessSession,
} from "../../lib/amplify-auth/auth";
import { isAmplifyConfigured } from "../../lib/amplify-auth/client";

type Status = "loading" | "signed-out" | "signed-in" | "error";

export default function AuthHarnessPage() {
  const [status, setStatus] = useState<Status>(() =>
    isAmplifyConfigured() ? "loading" : "error",
  );
  const [session, setSession] = useState<HarnessSession | null>(null);
  const [message, setMessage] = useState<string | null>(() =>
    isAmplifyConfigured()
      ? null
      : "Sign-in is not configured in this build. Set the Amplify backend env vars.",
  );

  const refresh = useCallback(() => {
    getSession()
      .then((s) => {
        setSession(s);
        setStatus(s ? "signed-in" : "signed-out");
        setMessage(null);
      })
      .catch(() => {
        // Safe, non-technical message (Req 1.3, 5.3). No internals, no token.
        setStatus("error");
        setMessage("Couldn't reach the sign-in service. Please try again.");
      });
  }, []);

  // On mount (including the return from Google's redirect), read the session.
  // The "not configured" case is handled by the lazy initial state above, so
  // the effect only kicks off the async read when configured. setState happens
  // in the promise callback, not synchronously in the effect body.
  useEffect(() => {
    if (isAmplifyConfigured()) {
      refresh();
    }
  }, [refresh]);

  const onSignIn = useCallback(async () => {
    setMessage(null);
    try {
      // Return to this harness route after Google.
      await signInWithGoogle(`${window.location.origin}/auth-harness`);
    } catch {
      setStatus("error");
      setMessage("Couldn't start Google sign-in. Please try again.");
    }
  }, []);

  const onSignOut = useCallback(async () => {
    try {
      await signOut();
    } catch {
      // Even if the server call fails, drop the client session below.
    } finally {
      setSession(null);
      setStatus("signed-out");
      setMessage(null);
    }
  }, []);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-6 p-6">
      <h1 className="text-xl font-semibold">Finlux — v2 sign-in harness</h1>
      <p className="text-center text-sm text-muted-foreground">
        Functional check of Google sign-in (spec 2). The final branded screen is
        spec 4.
      </p>

      {status === "loading" && <p>Checking session…</p>}

      {status === "signed-out" && (
        <button
          type="button"
          onClick={onSignIn}
          className="rounded-full border border-brand bg-brand px-5 py-2 text-brand-foreground hover:opacity-90 focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
        >
          Continue with Google
        </button>
      )}

      {status === "signed-in" && session && (
        <div className="flex flex-col items-center gap-3">
          <p className="text-sm">
            Signed in as{" "}
            <span className="font-medium">{session.name ?? session.email}</span>
          </p>
          <p className="text-xs text-muted-foreground">
            user id (sub): <code>{session.userId}</code>
          </p>
          <button
            type="button"
            onClick={onSignOut}
            className="rounded-full border border-brand/60 px-4 py-1.5 text-foreground hover:bg-brand-tint focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
          >
            Sign out
          </button>
        </div>
      )}

      {message && (
        <p role="alert" className="text-center text-sm text-red-600">
          {message}
          {status === "error" && (
            <>
              {" "}
              <button
                type="button"
                onClick={refresh}
                className="underline"
              >
                Retry
              </button>
            </>
          )}
        </p>
      )}
    </main>
  );
}
