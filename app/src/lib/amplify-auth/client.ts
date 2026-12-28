/**
 * v2 auth harness (spec amplify-auth-cognito, Frontend tasks 7–10).
 *
 * Thin, functional wiring of the Amplify Gen 3 client SDK for Google sign-in.
 * This is a MINIMAL harness to prove the end-to-end identity flow — the final
 * branded sign-in UI and app-wide session handling are spec 4
 * (frontend-v2-rewire). It is intentionally isolated from the v1 `lib/auth/*`
 * stack and does not touch the v1 home route.
 *
 * The backend is on another host (the Amplify backend URL), so the SDK uses
 * TOKEN mode: the session lives in the browser and the 15-min JWT is sent as a
 * Bearer header. URL + publishable key are client-safe (the key only grants
 * `anon`); they are inlined at build time from NEXT_PUBLIC_* env vars.
 */
import { createClient } from "@aws-amplifygen3/backend-client-js";

export const AMPLIFY_BACKEND_URL =
  process.env.NEXT_PUBLIC_AMPLIFY_BACKEND_URL ?? "";
export const AMPLIFY_BACKEND_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? "";

/** True when both the backend URL and publishable key are configured. */
export function isAmplifyConfigured(): boolean {
  return Boolean(AMPLIFY_BACKEND_URL && AMPLIFY_BACKEND_PUBLISHABLE_KEY);
}

let client: ReturnType<typeof createClient> | null = null;

/**
 * Lazily create the single browser client. Throws a clear error if the env
 * vars are missing (so the harness fails loudly rather than silently signed
 * out). Token mode is the default for a backend on another host.
 */
export function getAmplifyClient(): ReturnType<typeof createClient> {
  if (!isAmplifyConfigured()) {
    throw new Error(
      "Amplify backend is not configured: set NEXT_PUBLIC_AMPLIFY_BACKEND_URL " +
        "and NEXT_PUBLIC_AMPLIFY_BACKEND_PUBLISHABLE_KEY (see app/.env.example).",
    );
  }
  if (!client) {
    client = createClient(
      AMPLIFY_BACKEND_URL,
      AMPLIFY_BACKEND_PUBLISHABLE_KEY,
    );
  }
  return client;
}
