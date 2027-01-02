# Specs — Finlux

This folder holds **feature specs**. A spec is the structured way we build a
feature with Kiro, moving through three documents in order:

1. `requirements.md` — what the feature must do (user stories + acceptance
   criteria, ideally in EARS-style statements).
2. `design.md` — how it will be built (architecture, data models, interfaces,
   trade-offs).
3. `tasks.md` — the incremental, checkable implementation plan.

## Layout
```
.kiro/specs/
└── <feature-name>/        # kebab-case, e.g. transaction-categorization
    ├── requirements.md
    ├── design.md
    └── tasks.md
```

## Conventions
- One folder per feature, named in `kebab-case`.
- Keep the three documents in sync as the feature evolves.
- Specs may reference other files via `#[[file:<relative_path>]]`.

## Current specs
- `agentic-chat-layout` — static frontend layout of the agentic chat
  (requirements, design, tasks; implemented).
- `data-model-and-persistence` — core data model and persistence layer
  (requirements, design, tasks; implemented). ORM: TypeORM.
- `user-authentication` — registration, login, sessions, per-user isolation
  (requirements, design, tasks; implemented). Auth: email + bcrypt password,
  1h JWT access token, audit `session` table.
- `frontend-auth-integration` — wires the Next.js frontend to the auth backend:
  gated home route (login/registration when logged out; chat + log-out when
  logged in), token persistence, logout. Requirements drafted; design complete
  (Designer's UI/UX follows the chat's visual language; Tech Lead architecture
  decided: single-route toggle, in-memory + sessionStorage token, AuthProvider
  context, shared API client with status→message mapping and global 401
  handling). Tasks written; ready to implement.
- `transaction-http-api` — authenticated REST endpoints (GET/POST/PUT/DELETE)
  for the current user's transactions, layered on the existing user-scoped
  `TransactionsService` (`data-model-and-persistence`) and `JwtAuthGuard` +
  `@CurrentUser` (`user-authentication`). Requirements drafted (PM); design and
  tasks pending the Tech Lead.
- `conversational-agent-backend` — the backend brain of the chat: an
  authenticated chat endpoint and a Mastra-orchestrated Google Gemini agent. The
  agent's transaction tools are exposed by an **in-process MCP server** whose
  handlers are **HTTP clients of the transaction API** (`transaction-http-api`),
  forwarding the caller's JWT as `Authorization: Bearer` — the agent has **no
  direct database access** to transactions. Covers natural-language capture (with
  explicit confirmation), automatic categorization, and conversational Q&A over
  the user's own data, with conversation/message persistence (its own TypeORM
  tables) and guardrails that enforce the product non-goals (no real-money
  movement, no regulated advice). Requirements drafted (PM); design complete
  and tasks written (Tech Lead), incorporating the user's architecture decision
  (1a end-to-end JWT propagation, 2a in-process MCP) and the Layer 1 + Layer 3
  token-handling mitigations. **Implemented (Backend Engineer) and verified
  (Tech Lead): lint/format/build, 74 unit + 27 e2e green, migration round-trip
  confirmed.** Frontend wiring is a separate future spec.
- `frontend-chat-integration` — wires the Next.js chat UI (`agentic-chat-layout`)
  to the **implemented** `conversational-agent-backend` chat endpoints (verified
  in `agent/src/chat/`), consumed through the authenticated session + shared
  API client from `frontend-auth-integration`. Makes `MessageInput` functional, renders the live
  user/agent conversation (replacing the static samples), starts a conversation
  on the first message (`POST /conversations`) and continues it
  (`POST /conversations/:id/messages`), handles in-flight state and no duplicate
  turns, forwards the bearer token with global `401` handling, and shows safe
  non-disclosing errors (`400`/`404`/`502`/`503`/network). Streaming,
  conversation-history browsing, and rich transaction rendering are out of scope.
  Requirements drafted (PM); design complete (Tech Lead: shared `AuthApiClient`
  exposed via the auth context and reused through a thin typed `ChatApi` over
  `authedFetch`; dedicated `ChatProvider` for session state; optimistic user
  bubble reconciled from the server response; one fresh conversation per session;
  agent "typing" pending bubble). Tasks written (Tech Lead); ready to implement
  (Frontend Engineer). Note: fully satisfying the test requirement adds a
  frontend test runner (Vitest + RTL), flagged for the PM; the hard gate is
  `lint` + `build`.
- `password-reset` — self-service "forgot password" recovery for the
  unauthenticated user: a request step (enter email → if the account exists, a
  time-limited, single-use reset link is emailed) and a frontend reset landing to
  set a new password. Preserves Finlux's non-disclosure posture (the request
  response is identical whether or not the email is registered), resolves the
  user via the encrypted-email `email_bidx` blind index, stores only a hash of
  the reset token (like the `sessions` JWT hash), and enforces the existing
  password policy. Introduces Finlux's **first outbound-email capability**.
  Requirements drafted (PM); design complete and tasks written (Tech Lead,
  persisted by the PM because the Tech Lead role has no write tool here). Key
  decisions: Resend SDK `resend@6.37.0`; a dedicated `password_reset_tokens`
  table storing only a SHA-256 hash of the token (like `sessions`), single-use
  and superseded on re-request; reset-link lifetime fixed at **5 minutes in prod
  and dev** (PM decision); non-disclosing request response (identical for
  existing/non-existing, no timing oracle, no token/send for unknown emails);
  `400` for both weak-password and invalid/expired/used token (no oracle);
  pre-reset JWTs expire naturally (server-side revocation via
  `tokenVersion`/`passwordChangedAt` is a future enhancement); per-account
  cooldown + one-live-token cap for abuse/quota; dedicated frontend
  `/reset-password` landing plus a "forgot password" mode in `AuthScreen`. Email
  `from` uses Resend's sandbox `onboarding@resend.dev` in dev+prod for now
  (non-blocking; a verified Finlux domain is a later ops enhancement).
  **Implemented and verified (Backend + Frontend Engineers):** backend
  `lint`/`format:check`/`build`/`test` (171 unit) and frontend
  `lint`/`build`/`test` (38) green; `resend@6.37.0`; mailer faked in tests. Task
  6 (per-IP throttle) deferred (non-blocking). **DB verification closed:**
  migration `1730000004000` run/revert/run round-trip and backend `test:e2e
  password-reset` (6 tests) green against a live Postgres 18.1. Depends on
  `user-authentication`, `pii-encryption-at-rest`, `data-model-and-persistence`,
  `frontend-auth-integration` (all implemented).
- `password-history` — cross-cutting security rule: prevent reuse of a recent
  past password. Keeps a per-user `password_history` of **bcrypt hashes only**
  (never plaintext), populated at **registration** and on each **password
  reset**, and rejects (via bcrypt-compare) any new password matching the user's
  last **N = 5** (configurable; includes the current password). Integrates into
  the `password-reset` confirm step with a clear reuse message shown ONLY
  post-token (so the request step's non-disclosure is unchanged); a future
  in-session "change password" flow will reuse the same rule. Requirements
  drafted (PM); design complete and tasks written (Tech Lead, folding the
  Solution Architect's analysis; persisted by the PM as the Tech Lead role has no
  write tool here). Key decisions: reuse-check runs **before** consuming the
  reset token (a reuse rejection does not burn the token; the atomic consume
  stays the race barrier); the current password lives as a `password_history` row
  so the N-window is a single source (`ORDER BY created_at DESC LIMIT N`), pruned
  on insert; a standalone `PasswordHistoryService` (injects only its repo +
  `HashingService` + `ConfigService`, never `UsersService`, to avoid cycles)
  consumed by register (atomic user + first row) and the reset confirm; config
  `PASSWORD_HISTORY_DEPTH` (default 5); migration `1730000005000`. Documented
  trade-off: a valid live reset token enables a reuse oracle (match/no-match only,
  post-token) — accepted per Req 5.2. **Implemented and verified (Backend
  Engineer):** backend gates green (184 unit tests); DB-verified on live
  Postgres 18.1 (migration `1730000005000` run/revert/re-run round-trip; `test:e2e`
  44 across 6 files, incl. 6 new password-history and password-reset still
  intact); `HashingModule` extracted to remove the triplicated provider. Depends
  on `user-authentication`, `data-model-and-persistence`, `password-reset`
  (all implemented).

### Migration to v2.0.0 (AWS Amplify Gen 3)
Architecture reorganization v1.0.0 → v2.0.0: Amplify Gen 3 hosts the frontend and
the data backend (Google-only Cognito + managed Postgres with RLS), while the
agent is reduced to a stateless NestJS service on AWS Lambda (Strands Agents +
Bedrock), consuming the Amplify data API with the user's JWT. Architecture
decisions settled (Solution Architect + product owner). The migration is split
into four sibling specs below — each carries its own context, requirements,
design, and tasks; there is no separate framework/overview document.
- `amplify-data-backend` — **spec 1 (the foundation)**: the business rules for
  the v2 data (transactions, conversations, and messages): what is kept, per-user
  ownership, what a user can do with their own data, and privacy + non-disclosing
  isolation between users. No migration of v1 data. **Requirements rewritten at
  the business level and settled (PM)** — the technical detail (schema, per-row
  isolation, access control, data API contract, migrations) is **delegated to the
  Tech Lead** (supported by the Solution Architect) in `design.md`/`tasks.md`.
  Depends on `amplify-auth-cognito` (which provides the user's identity).
- `amplify-auth-cognito` — **spec 2**: the business rules for v2 sign-in —
  **Google account only** (no Finlux email/password, registration, reset, or
  password history): establishing a session, a stable per-user identity for the
  rest of v2, first-time vs returning users, bounded session + sign-out, and the
  brand/trust of the sign-in experience. **Requirements drafted (PM); design
  complete and tasks written (Tech Lead, folding the Solution Architect's
  identity review).** Key decisions: the JWT **`sub` is the canonical identity**
  (= spec 1 `user_id = auth.uid()`), server-asserted; declarative `backend.auth`
  (Google-only) in `app/amplify.jsonc` replacing the out-of-band `env edit`
  config, Google secret as a backend secret var; **own branded sign-in screen +
  SDK `auth.signIn.social` in token mode** (not the hosted page); session =
  **7-day cookie → 15-min JWT, no refresh**, re-exchange on 401, sign-out via
  `POST /auth/sign-out` + client discard; the agent service (spec 3)
  **forwards the JWT** (Amplify + RLS is the authority — the historical "JWKS
  guard" is at most optional fail-fast, corrected). Tasks split **Backend
  Engineer** (auth config/infra + token contract + preview verification) vs
  **Frontend Engineer** (a thin functional sign-in/out harness; final branded UI
  is spec 4). **Implemented:** Backend 1–5 done (declarative Google-only
  `backend.auth` in `app/amplify.jsonc`, `GOOGLE_CLIENT_ID`/`_SECRET` backend
  vars, `trustedOrigins`, `app/AUTH_CONTRACT.md`) + Frontend 7–9 done (SDK wiring
  + a functional `/auth-harness`; lint/build/test green). Two **interactive
  preview checks remain** (repeat-sign-in `sub` stability, sign-out cookie
  invalidation — need a real Google login) and gate a production cutover; a
  build-blocked auth apply was bridged via `env edit` (site build is spec 4).
  Provides the identity that spec 1 (`amplify-data-backend`) consumes; superseded
  v1 `user-authentication`/`password-reset`/`password-history` for v2.
- `agent-service-strands-fargate` — **spec 3**: the business rules for the v2
  conversational agent — an authenticated conversation that reasons **only over
  the user's own data** and acts **on the user's behalf** (session from spec 2,
  data from spec 1): natural-language capture with explicit confirmation,
  automatic categorization, grounded Q&A (figures traceable, never invented,
  currency-explicit/no FX), one-by-one + same-month duplicate check, guardrails
  (no real-money movement, no regulated advice, injection-resistant, PII-safe),
  and Spanish/English + currency defaults. Continues the v1
  `conversational-agent-backend` product behavior under the v2 architecture.
  **Requirements drafted (PM); design complete and tasks written (Tech Lead,
  folding the Solution Architect's service architecture).** Key decisions: a
  **stateless NestJS Lambda Web Function** running **Strands Agents + Amazon
  Bedrock** (Claude Sonnet via a `us.` inference profile; plan-B: direct Bedrock
  Converse via AWS SDK v3 if Strands doesn't fit); **v1-shaped conversation
  endpoints** (`POST /conversations`, `/conversations/:id/messages`, …), stateless
  with conversation/messages persisted **via the Data API** (not local TypeORM);
  **MCP tools rewritten as PostgREST Data API clients** forwarding the user's JWT
  (Layer 1 RequestContext + Layer 3 host allowlist preserved); a **JWT guard that
  verifies offline (JWKS) as fail-fast + forwards** (Data API + RLS is the
  authority); the v1 system-prompt + egress guardrail ported. Deltas to watch:
  `amount` is a **number** now, `sub` is **not** a uuid, `apikey` mandatory,
  `conversations` immutable. **100% backend** — Backend Engineer (tools, guard,
  Strands/Bedrock, orchestration, tests) + DevOps (Web Function bootstrap +
  endpoint + execution role `bedrock:InvokeModel` only, no Amplify IAM); the frontend wiring is
  spec 4. Depends on specs 1 and 2 (implemented).
- `frontend-v2-rewire` — **spec 4**: the frontend pointing at Cognito (auth) and
  the agent service `/conversations` (chat). **Written as-built and implemented.**
  Google sign-in gates the app via the Amplify SDK (spec 2); the chat talks to the
  stateless agent (spec 3) over `POST /conversations` + `POST /conversations/:id/messages`
  with the session's 15-min bearer JWT and a re-exchange-on-401. **Deviation from
  the original one-line plan:** the frontend does **not** call the Amplify Data
  API directly — the agent consumes it on the user's behalf (a cleaner split,
  recorded in `design.md` Decision 2), so the realized targets are auth + chat,
  not auth + data + chat. The v1 email/password auth surface (forms, client token
  storage, client JWT parsing, email/password + password-reset API methods/types)
  was removed in this spec. Requirements/design/tasks written (as-built);
  `lint` + `build` green and `pnpm --dir app test` 21/21 green (the chat tests
  were re-synced to the Spanish UI labels). Depends on specs 1, 2, and 3 (all
  implemented).
