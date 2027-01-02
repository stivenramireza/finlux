# Tasks — Frontend v2 rewire

> **As-built task list (spec 4).** The v2 frontend was implemented directly
> (reusing the v1 chat UX + the spec-2 Amplify sign-in), then this spec was
> written to document it. Checkboxes reflect what is already in the tree
> (`[x]` done) vs. flagged debt (`[ ]`). Frontend-only (`app/`), Next.js 16 +
> React 19, Tailwind v4, pnpm/Node 24.22.1. No backend changes. Hard gate:
> `pnpm --dir app lint` + `pnpm --dir app build`.

## Implemented (as-built)

- [x] 1. Amplify Google sign-in client wiring
  - `app/src/lib/amplify-auth/client.ts`: single lazy Amplify Gen 3 browser
    client (`createClient`) in token mode from `NEXT_PUBLIC_AMPLIFY_BACKEND_URL`
    + `NEXT_PUBLIC_AMPLIFY_BACKEND_PUBLISHABLE_KEY`; `isAmplifyConfigured()`.
  - `app/src/lib/amplify-auth/auth.ts`: `signInWithGoogle`, `getSession`,
    `getAccessToken` (15-min JWT, fetched per request), `signOut`. Never logs the
    JWT.
  - _Requirements: 2.1, 2.5, 6.2 · Design: Decision 1_

- [x] 2. Auth provider + shared authenticated client
  - `app/src/lib/auth/auth-provider.tsx`: `status`/`user` state; `getSession()`
    on mount (also completes the Google redirect on `/`); never stores the JWT;
    builds the shared `AuthApiClient` with `getToken: getAccessToken` and an
    `onUnauthorized` that re-reads the session (no logout loop).
  - `app/src/lib/auth/api-client.ts`: `authedFetch` attaches the bearer token +
    routes `401` to `onUnauthorized`; `config.ts` reads
    `NEXT_PUBLIC_API_BASE_URL` (the agent) with no fallback.
  - _Requirements: 2.3, 2.4, 4.1, 6.1 · Design: Decisions 3, 5_

- [x] 3. Gated home route
  - `app/src/app/page.tsx` → `AuthGate`; `app/src/components/auth/auth-gate.tsx`
    renders `LoadingCard` / `AuthScreen` / `ChatShell + LogoutButton` by status.
  - `app/src/components/auth/auth-screen.tsx`: branded, Spanish, single
    "Continuar con Google" button with redirecting + error states.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2 · Design: Decision 5_

- [x] 4. Chat wired to the agent service
  - `app/src/lib/chat/chat-api.ts`: `startConversation` (`POST /conversations`),
    `sendMessage` (`POST /conversations/:id/messages`); status→error mapping;
    `GET` list/messages defined but not wired. No `/agent` prefix, no `apikey`.
  - `app/src/lib/chat/chat-provider.tsx`: optimistic bubble, one conversation per
    session, in-flight guard, reconcile on success, safe failure handling
    (`401`/`404`/`400`/`502`/`503`/network).
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 4.2, 4.3, 4.4, 4.5, 4.6 ·
    Design: Decisions 2, 3, 4_

- [x] 5. Remove the v1 auth surface (dead-code cleanup)
  - Deleted `app/src/lib/auth/{jwt,token-storage,validation}.ts` and
    `app/src/components/auth/{auth-field,auth-submit-button}.tsx`.
  - Reduced `app/src/lib/auth/api-client.ts` to the constructor + `authedFetch`
    (removed `register`/`login`/`requestPasswordReset`/`confirmPasswordReset`,
    `ApiResult`, `PasswordResetOutcome`, and the v1 type imports).
  - Reduced `app/src/lib/auth/types.ts` to `PublicUser` only.
  - _Requirements: 5.1, 5.2 · Design: Decision 6_

- [x] 6. Verify the hard gate
  - `pnpm --dir app lint` ✅, `pnpm --dir app build` ✅ after the cleanup.
  - _Requirements: 6.1, 6.2_

## Tests

- [x] 7. Re-sync the chat tests with the Spanish UI
  - `app/src/lib/chat/chat-send-flow.test.tsx` queried English labels
    (`Message Finlux`, `Send message`, `Finlux is thinking…`, `Retry`) the
    españolized UI no longer had. Fixed by adapting the queries to the real
    Spanish labels/copy (input `getByLabelText('Escribe a Finlux')`, button
    `Enviar mensaje`, pending `Finlux está pensando…`, retry `Reintentar`, and
    the `no se pudo enviar` / `no está disponible` error copy). Tests only — no
    production component changed; no accessibility issue found.
  - _Status: **done.** `pnpm --dir app test` → 21/21 pass
    (`chat-api.test.ts` 12 + `chat-send-flow.test.tsx` 9)._
  - _Requirements: 3 (coverage) · Design: "Testing"_

## Notes
- **Scope guard:** no backend change; no Data API calls from the frontend (the
  agent owns data access); no conversation-history browsing, streaming, voice, or
  rich transaction rendering; no v1 email/password surface.
- Depends on specs 1, 2, 3 (all implemented).

## Status
- Tasks 1–7 done (as-built + v1 cleanup + chat tests re-synced). `lint` +
  `build` green; `pnpm --dir app test` 21/21 green.
