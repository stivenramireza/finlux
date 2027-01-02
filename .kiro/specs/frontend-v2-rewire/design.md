# Design — Frontend v2 rewire

> **As-built design (spec 4).** Written after the frontend was implemented, to
> document what actually shipped in `app/` (Next.js 16, App Router, React 19,
> Tailwind v4). It reuses the v1 chat UX (`agentic-chat-layout` +
> `frontend-chat-integration`) and the spec-2 Amplify Google sign-in, wired to
> the v2 agent service (spec 3). Authoritative for the current code; any future
> change updates this document.

## Goal
Point the Finlux web client at the v2 stack: **Google sign-in via Amplify
(spec 2)** gates the app, and the chat talks to the **agent service (spec 3)**
over its `/conversations` HTTP surface, carrying the Amplify session's 15-minute
JWT as a bearer token. The frontend **does not** call the Amplify Data API
(spec 1) — the agent reaches the user's data on the user's behalf. All v1
email/password auth code was removed.

## Tech context (verified against the code)
- Next.js **16.4.5**, React 19, TypeScript, Tailwind v4, pnpm/Node 24.22.1.
- Single route `/` (`app/src/app/page.tsx`) → `<AuthGate />`. Root layout
  (`app/src/app/layout.tsx`, `lang="es"`) wraps everything in `<AuthProvider>`;
  metadata/brand are Spanish.
- UI copy is **Spanish** (`auth-screen`, `message-input`, layout metadata).

## Decisions

### Decision 1 — Auth is the Amplify session; the provider never stores the token
`app/src/lib/amplify-auth/` is the v2 auth backbone:
- `client.ts` — lazily creates the single Amplify Gen 3 browser client via
  `createClient(AMPLIFY_BACKEND_URL, AMPLIFY_BACKEND_PUBLISHABLE_KEY)` in **token
  mode** (backend on another host). `isAmplifyConfigured()` gates whether auth is
  attempted at all.
- `auth.ts` — `signInWithGoogle(callbackURL)` (→ `auth.signIn.social({ provider:
  "google" })` then redirect to the authorize URL), `getSession()`, `signOut()`
  (ends the 7-day cookie server-side **and** discards the client session), and
  `getAccessToken()` (→ `auth.token()`, a ~15-minute JWT fetched right before
  each request). The JWT is never logged.

`app/src/lib/auth/auth-provider.tsx` is the single source of auth state
(`status: 'undetermined' | 'authenticated' | 'unauthenticated'`, `user`). On
mount it calls `getSession()` (which also completes the Google redirect on `/`).
It **never stores the JWT** — the Amplify SDK owns session persistence; the
provider asks for a fresh token before each request. `user` is the mapped
`PublicUser` (`id` = JWT `sub` = canonical Finlux user id).

### Decision 2 — The frontend does not call the Data API (the agent does)
The frontend talks to exactly two backends: **Amplify** (auth) and the **agent
service** (chat). It makes **no** PostgREST calls to `<backend>/rest/...` and
attaches **no** `apikey` header. All transaction/conversation/message data flows
through the agent, which forwards the user's JWT to the Data API server-side
(spec 3). This is the one real divergence from the README's one-line plan
("Cognito + Amplify data API + `/agent`") and is a cleaner split: the data API is
consumed on the user's behalf by the agent, not by the browser.

### Decision 3 — One shared authenticated client; chat is a thin typed layer
`app/src/lib/auth/api-client.ts` (`AuthApiClient`) is the single request
primitive: `authedFetch(path, init)` awaits `getAccessToken()`, sets
`Authorization: Bearer <token>` when present, `Content-Type: application/json`,
targets `${baseUrl}${path}` (base = `NEXT_PUBLIC_API_BASE_URL`, the agent), and
on `401` invokes `onUnauthorized()`. After the v1 cleanup it holds **only** the
constructor + `authedFetch` (the v1 `register`/`login`/password-reset methods and
their types were removed).

`app/src/lib/chat/chat-api.ts` (`ChatApi`) wraps that client with typed methods
and status→error mapping:
- `startConversation(message, title?)` → `POST /conversations` → 201
  `{ conversation, messages }`.
- `sendMessage(id, message)` → `POST /conversations/:id/messages` → 201
  `{ messages }`.
- `listConversations()` / `listMessages(id)` (`GET`) are **defined but
  deliberately not wired** (reserved for a future history spec).
- Mapping: transport → `network`; `401` → `aborted-unauthorized` (handled
  globally by `authedFetch`); `400` → `validation`; `404` → `not-found`;
  `502`/`503` → `unavailable`; else → `unknown`. Paths are relative to the agent
  base URL (there is **no** `/agent` prefix).

### Decision 4 — Chat state in a dedicated provider, one conversation per session
`app/src/lib/chat/chat-provider.tsx` (`ChatProvider`, mounted inside
`ChatShell`) holds `conversationId`, `messages`, `status`, `error`,
`lastAttemptedText`, and an `inFlightRef` guard. `sendMessage`:
- no-ops on empty/whitespace; rejects `> MAX_MESSAGE_LENGTH` (4000) client-side
  as a `validation` error without sending; blocks a concurrent send.
- appends an **optimistic** user bubble, sets `status: 'sending'`.
- first send (`conversationId === null`) → `startConversation`; later sends →
  `sendMessage` on the stored id (one fresh conversation per session).
- on success, `reconcile()` replaces the optimistic bubble with the authoritative
  server turns; on failure, `handleFailure()` removes the optimistic bubble (no
  fabricated reply), keeps `lastAttemptedText` for retry, resets
  `conversationId` on `404`, and silently drops the turn on
  `aborted-unauthorized` (the gate handles the session).

### Decision 5 — Gating and re-exchange on 401
`app/src/components/auth/auth-gate.tsx` renders by `status`: `undetermined` →
`LoadingCard`; `unauthenticated` → `AuthScreen`; `authenticated` →
`<ChatShell headerAction={<LogoutButton />} />`. The provider's `onUnauthorized`
**re-reads the Amplify session** rather than blindly logging out, so an API 401
only returns to the sign-in screen when the session is really gone (no logout
loop). The 15-minute JWT is re-exchanged from the 7-day cookie by the SDK.

### Decision 6 — v1 auth surface removed
The v2 sign-in is Google-only (`AuthScreen` has a single "Continuar con Google"
button). The v1 email/password stack was deleted in this spec:
`lib/auth/{jwt,token-storage,validation}.ts`, `components/auth/{auth-field,
auth-submit-button}.tsx`, the v1 `AuthApiClient` methods
(`register`/`login`/`requestPasswordReset`/`confirmPasswordReset`) and their
types (`LoginInput`/`RegisterInput`/`LoginResult`/`AuthError`/`ApiResult`/
`PasswordResetOutcome`). `types.ts` keeps only `PublicUser`.

## File map (current)
```
app/src/
├── app/
│   ├── layout.tsx            # AuthProvider wrapper, es, Finlux metadata
│   └── page.tsx              # → AuthGate
├── components/auth/
│   ├── auth-gate.tsx         # gate by status
│   ├── auth-screen.tsx       # branded "Continuar con Google"
│   ├── auth-brand.tsx, loading-card.tsx, logout-button.tsx
├── components/chat/          # reused chat UI (shell/header/list/bubble/
│   │                          pending/welcome/input/error-notice/messages.ts)
├── lib/amplify-auth/
│   ├── client.ts             # Amplify Gen 3 client (token mode)
│   └── auth.ts               # signIn.social / getSession / getAccessToken / signOut
├── lib/auth/
│   ├── auth-provider.tsx     # auth state + shared AuthApiClient
│   ├── api-client.ts         # authedFetch (bearer + global 401) only
│   ├── config.ts             # getApiBaseUrl() from NEXT_PUBLIC_API_BASE_URL
│   └── types.ts              # PublicUser only
└── lib/chat/
    ├── chat-provider.tsx     # ChatProvider + useChat
    ├── chat-api.ts           # ChatApi over authedFetch
    └── types.ts              # Conversation / ChatMessageDto / result shapes
```

## Configuration (`app/.env.example`)
- `NEXT_PUBLIC_API_BASE_URL` — agent service base URL (the chat target).
- `NEXT_PUBLIC_AMPLIFY_BACKEND_URL`, `NEXT_PUBLIC_AMPLIFY_BACKEND_PUBLISHABLE_KEY`
  — the Amplify backend (auth). The publishable key is an anon-scoped key, not a
  secret.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` — backend auth config referenced by
  `app/amplify.jsonc` (Google-only `backend.auth`).

## Verification
- `pnpm --dir app lint` ✅ and `pnpm --dir app build` ✅ (the hard gate).
- `pnpm --dir app test` ✅ 21/21 (`chat-api.test.ts` 12 +
  `chat-send-flow.test.tsx` 9). The chat test queries match the Spanish UI
  labels (`Escribe a Finlux`, `Enviar mensaje`, `Finlux está pensando…`,
  `Reintentar`).

## Status
- As-built design documenting the shipped v2 frontend.
- Depends on specs 1, 2, 3 (all implemented).
