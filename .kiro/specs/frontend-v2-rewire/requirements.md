# Requirements — Frontend v2 rewire

## Overview
This is **spec 4** of Finlux's migration from v1.0.0 to v2.0.0. It defines, **at
the business level**, how the Finlux web client (`app/`, the Next.js app) behaves
in v2: the user **signs in with their Google account**, and then holds a
**conversation with the Finlux agent** about their own finances. It ties together
the three prior v2 specs from the user's point of view:

- **Sign-in** uses the Google-only session from `amplify-auth-cognito` (spec 2).
- **The conversation** talks to the stateless agent service from
  `agent-service-strands-fargate` (spec 3), which is the single component the
  frontend exchanges data with.
- **The user's data** (transactions, conversations, messages) lives in the v2
  data backend from `amplify-data-backend` (spec 1) — but the **frontend never
  touches that data backend directly**; the agent reaches it on the user's
  behalf (see the as-built note below).

> **As-built spec.** Unlike specs 1–3, this document was written **after** the
> frontend was implemented, to record what actually shipped. The implementation
> reused the v1 chat UX (`agentic-chat-layout` + `frontend-chat-integration`)
> and the v2 sign-in wiring (`amplify-auth-cognito`) and connected them to the
> v2 agent. Where the original one-line plan in `.kiro/specs/README.md` said the
> frontend would point at "Cognito (auth), the Amplify data API (data), and
> `/agent` (chat)", the shipped reality is: **auth ✅, chat ✅, and the data API
> is consumed by the agent, not by the frontend** (a cleaner split, recorded in
> `design.md` Decision 2). This spec documents the shipped behavior; the task
> list is marked accordingly.

## Terminology (business)
- **User**: the person using Finlux; in v2 their identity is their Google account.
- **Sign in / sign out**: starting and ending the authenticated session (spec 2).
- **Session**: the authenticated state that lets the user reach their own data
  for a bounded time; the client never stores the raw token (spec 2 owns it).
- **Conversation**: a chat thread with the Finlux agent; one is started on the
  user's first message and continued for the rest of the session.
- **Turn**: one user message and the agent's reply.

## Dependencies and relationships
- `amplify-auth-cognito` (spec 2, implemented) — provides Google sign-in, the
  session/token model, and sign-out that this frontend drives.
- `agent-service-strands-fargate` (spec 3, implemented) — provides the
  `/conversations` HTTP surface this frontend consumes with the bearer token.
- `amplify-data-backend` (spec 1, implemented) — holds the user's data; reached
  **by the agent**, not by this frontend.
- `agentic-chat-layout` + `frontend-chat-integration` (v1, implemented) — the
  chat UI and its state machine, reused in v2 with the same HTTP contract.

## Requirements

### Requirement 1 — Gate the app on the Google session
**User story:** As a user, I want the app to show me a sign-in screen when I am
signed out and my chat when I am signed in, so I always see the right thing.

#### Acceptance criteria
1. WHEN the app loads AND the session state is not yet known THEN the app SHALL
   show a neutral loading state (never a flash of the signed-out or signed-in UI).
2. WHEN the user is not signed in THEN the app SHALL show the branded sign-in
   screen with a single "Continue with Google" action.
3. WHEN the user is signed in THEN the app SHALL show the chat, with a sign-out
   control available.
4. WHEN the Amplify backend is not configured THEN the app SHALL treat the user
   as signed out rather than crash.

### Requirement 2 — Sign in and out with Google
**User story:** As a user, I want to sign in with my Google account and sign out
when done, so I control my session.

#### Acceptance criteria
1. WHEN the user activates "Continue with Google" THEN the app SHALL start the
   Google sign-in flow and indicate it is redirecting.
2. WHEN sign-in cannot be started THEN the app SHALL show a clear, retryable
   error and return the button to its normal state.
3. WHEN Google returns the user to the app THEN the app SHALL recognize the
   established session and show the chat.
4. WHEN the user signs out THEN the app SHALL end the session (server-side and
   on the client) and return to the sign-in screen.
5. The client SHALL NOT store the raw access token itself; it obtains a fresh
   token from the session right before each request (spec 2 owns persistence).

### Requirement 3 — Send a message and see the agent reply
**User story:** As a user, I want to type a message and get the agent's answer in
the conversation, so I can manage my finances by chatting.

#### Acceptance criteria
1. WHEN the user sends their first message THEN the app SHALL start a new
   conversation and render both the user message and the agent reply in order.
2. WHEN the user sends a later message THEN the app SHALL continue the same
   conversation for the rest of the session.
3. WHILE a turn is in flight THEN the app SHALL disable sending and show a
   pending indicator, and SHALL NOT allow a second concurrent send.
4. WHEN a message is empty or whitespace-only THEN the app SHALL do nothing and
   keep the user's focus.
5. WHEN a message exceeds the backend length limit THEN the app SHALL reject it
   client-side without sending and keep the text recoverable.
6. The app SHALL show an optimistic user bubble immediately and reconcile it
   with the authoritative server turns on success, never fabricating an agent
   reply.

### Requirement 4 — Handle session expiry and errors safely
**User story:** As a user, I want clear, non-alarming behavior when something
goes wrong, so I am never stuck or misled.

#### Acceptance criteria
1. WHEN a request fails because the session is no longer valid (401) THEN the
   app SHALL drop the in-flight turn silently, re-check the session, and, if it
   is really gone, return to the sign-in screen — without a logout loop.
2. WHEN the agent service is unavailable (502/503) THEN the app SHALL show a
   safe "try again" error and keep the attempted text recoverable.
3. WHEN a request is malformed (400) THEN the app SHALL show a generic
   validation error without disclosing internals.
4. WHEN the active conversation is not found (404) THEN the app SHALL reset so
   the next message starts a fresh conversation.
5. WHEN the network fails THEN the app SHALL show a distinct, retryable error.
6. Error messages SHALL never disclose tokens, backend internals, or stack
   details.

### Requirement 5 — No v1 authentication surface
**User story:** As the product owner, I want v2 to expose only Google sign-in,
so there is no dead or confusing email/password path.

#### Acceptance criteria
1. The app SHALL NOT present email/password login, self-service registration,
   password reset, or password-history UI.
2. The codebase SHALL NOT carry dead v1 auth code (forms, client-side token
   storage, client JWT parsing, email/password API calls) — removed in this spec.

### Requirement 6 — Configuration by environment
**User story:** As an operator, I want all environment-specific values supplied
by configuration, so the same build runs in dev, preview, and production.

#### Acceptance criteria
1. The agent service base URL SHALL come from configuration
   (`NEXT_PUBLIC_API_BASE_URL`); a missing value SHALL fail clearly and early.
2. The Amplify backend URL and publishable key SHALL come from configuration
   (`NEXT_PUBLIC_AMPLIFY_BACKEND_URL`, `NEXT_PUBLIC_AMPLIFY_BACKEND_PUBLISHABLE_KEY`).
3. Required keys SHALL be documented in `app/.env.example`; secrets SHALL NOT be
   committed by value.

## Non-goals
- Conversation history browsing / resuming a past conversation (one fresh
  conversation per session; the list/read endpoints exist but are not wired).
- Streaming replies, voice, or rich transaction rendering.
- Direct frontend access to the data API (the agent owns data access).
- Any v1 email/password, registration, reset, or password-history experience.

## Status
- Requirements: written as-built (PM-level). Reflects the shipped v2 frontend.
- Design: `design.md`. Tasks: `tasks.md` (implemented; cleanup of v1 dead code
  done in this spec).
- Depends on specs 1, 2, 3 (all implemented).
