# Tasks — Sign-in with Google (Cognito)

Implementation plan. **spec 2** of the v2 migration. Sign-in with **Google only**
on Amplify Gen 3 (Region us-east-2, app `finlux`, env `preview`/branch `develop`;
`production` not touched). Produces the canonical identity (`sub = auth.uid() =
spec-1 `user_id`) and a documented session/token contract that specs 3 and 4
consume.

Authored by the Tech Lead against `design.md` (which folds the Solution
Architect's review). Work is split between the **Backend Engineer** (auth
config/infra + contract + preview verification) and the **Frontend Engineer** (a
**thin, functional** sign-in/out harness — final branded UI is spec 4). The
spec 2 ↔ spec 4 boundary (Decision 6): *spec 2 delivers a working but unstyled
sign-in/sign-out establishing the identity + token contract; spec 4 replaces the
placeholder UI and wires session handling app-wide.*

> `.kiro/specs/**` checkboxes are marked by the Tech Lead/PM (engineers are
> read-only on specs). Run `aws amplifygen3` commands from `app/` (the Amplify
> project root). Never commit secrets. `production` is out of scope — only
> `develop`/`preview`.

## Backend Engineer

- [x] 1. Declare `backend.auth` (Google-only) in `app/amplify.jsonc`
  - Added the root `backend.auth` block (Google-only: `emailAndPassword.enabled:
    false` + `socialProviders.google` with `${env:GOOGLE_CLIENT_ID}` /
    `${env:GOOGLE_CLIENT_SECRET}`) plus an `env.preview` override carrying
    `trustedOrigins`.
  - **Finding (important):** an `env.<name>.backend.auth` override **replaces the
    root block whole — it does NOT merge**. A first attempt with only
    `trustedOrigins` in `env.preview` left preview with **no sign-in method**
    (CLI warned "no one can sign in"). Fixed by repeating the full auth block in
    `env.preview` + the `trustedOrigins`. Valid JSONC confirmed.
  - _Requirements: 1.1, 1.4, 6.2 · Design: Decision 3_

- [x] 2. Register the Google OAuth client(s) + set the secret var (per env)
  - The Google OAuth client already existed and works; its callback is
    `https://develop-iiv4--finlux.backend.amplify.app/auth/callback/google`
    (confirmed via the social sign-in response — must be in the Google client's
    Authorized redirect URIs per environment).
  - `GOOGLE_CLIENT_SECRET` already set as a BACKEND secret var in `preview`;
    added `GOOGLE_CLIENT_ID` as a BACKEND var. Documented both by key name in
    committed examples (`app/.env.amplify.example`; also fixed the `.gitignore`
    so `*.example` files are trackable).
  - _Requirements: 6.1, 6.2 · Design: Decisions 3, 7_

- [x] 3. Set `trustedOrigins` for preview (app origin + localhost)
  - `env.preview.backend.auth.trustedOrigins` = `["http://localhost:3000"]`. The
    preview app's own Amplify URL (`https://preview-7qsn--finlux.amplify.app`) is
    **already trusted without an entry** (Amplify trusts an env's own hosted
    URLs), so only the local dev server needs listing. No localhost in
    production. Confirmed present in the live applied config.
  - _Requirements: 4.2, 5.1 · Design: Decisions 3, 5_

- [x] 4. Apply to preview and reconcile without rebuilding the pool
  - Google-only config applied to `preview`; backend stays `READY`, Google still
    operational, **pool not recreated** (same `clientId`, social sign-in still
    returns Google's authorize URL). Deploy succeeds under the managed-IAM model.
  - **Deviation (build-blocked):** the `deploy` via the Next.js adapter **fails at
    the site build** ("Couldn't find any pages or app directory" — a spec-4
    concern), and that failure aborts persisting the auth phase. As a bridge, the
    auth config (incl. `trustedOrigins`) was applied with `env edit --auth-config`
    so the live `preview` env is correct now; `app/amplify.jsonc` remains the
    declarative source of truth and will reconcile on the first successful site
    deploy (spec 4 fixes the build).
  - _Requirements: 2.3, 3.1 · Design: Decisions 1, 3, 7_

- [x] 5. Document the session/token contract for specs 3 & 4
  - Written in `app/AUTH_CONTRACT.md`: sign-in method, `sub` canonical (=
    `user_id`), claims, 7-day cookie → 15-min JWT (no refresh) with 401
    re-exchange, `POST /auth/sign-out`, endpoints, trusted origins, and that
    consumers **forward the JWT** (Data API + RLS is the authority). Also recorded
    the OIDC/JWKS finding from task 6.
  - _Requirements: 3.1, 3.2, 4.1 · Design: Decisions 1, 2, 5_

- [~] 6. Backend preview verification (empirical)
  - **Done (automatable):** Google social sign-in returns Google's authorize URL
    with the correct `client_id` + `redirect_uri` (check: config resolves, pool
    not rebuilt); **JWKS/OIDC available** — `GET /.well-known/openid-configuration`
    `200`, `iss` = backend URL, `jwks_uri` = `<backend>/auth/jwks` `200` (so
    spec 3's optional guard *can* verify offline; recorded in `AUTH_CONTRACT.md`);
    cross-env `sub` divergence noted (separate pools).
  - **Pending — interactive (not automatable here):** repeat-sign-in `sub`
    stability (check 1) and `POST /auth/sign-out` invalidates the cookie
    (check 5) both need a real Google login (OAuth redirect + browser). To be
    confirmed via the frontend harness / a manual preview sign-in before any
    production cutover.
  - _Requirements: 2.2, 2.3, 3.3, 4.3 · Design: Verification_

## Frontend Engineer

- [x] 7. Add the Amplify auth client wiring (thin)
  - Installed `@aws-amplifygen3/backend-client-js@1.0.0`. Added isolated module
    `src/lib/amplify-auth/`: `client.ts` creates the SDK client in **token mode**
    from `NEXT_PUBLIC_AMPLIFY_BACKEND_URL` / `NEXT_PUBLIC_AMPLIFY_BACKEND_PUBLISHABLE_KEY`
    (client-safe, never hard-coded; `isAmplifyConfigured()` guard), and `auth.ts`
    wraps `signIn.social` / `getSession` / `signOut`. Kept separate from the v1
    `lib/auth/*` stack. Documented the two `NEXT_PUBLIC_AMPLIFY_*` keys in
    `app/.env.example`.
  - _Requirements: 1.1, 3.1 · Design: Decisions 4, 5, 6_

- [x] 8. "Continue with Google" sign-in (functional harness)
  - `src/app/auth-harness/page.tsx` (isolated Client Component route
    `/auth-harness`, not touching the v1 home): a "Continue with Google" button
    calling `signIn.social({ provider: "google", callbackURL:
    <origin>/auth-harness })`, callback handling that reads the session on return
    (the SDK mints the 15-min JWT from the cookie), and safe non-technical error
    copy + Retry. Minimal styling (brand tokens only) — final branded screen is
    spec 4.
  - _Requirements: 1.1, 1.2, 1.3, 2.1, 5.1, 5.3 · Design: Decisions 4, 6_

- [x] 9. Functional sign-out + session usability
  - Sign-out does **both**: `backend.auth.signOut()` (ends the session
    server-side) **and** discards the client session (even if the server call
    fails). The lazy **401 re-exchange** (15-min JWT renewed from the 7-day
    cookie) is handled by the SDK per contract. The JWT/secrets are never logged.
  - _Requirements: 4.1, 4.2, 4.3, 6.1 · Design: Decision 5_

- [~] 10. Frontend preview verification (empirical)
  - **Done (automatable gates):** `pnpm lint` ✓, `pnpm build` ✓ (TypeScript
    type-check confirms the SDK API used compiles against the real types),
    `pnpm test` ✓ (38 v1 tests intact — harness doesn't break v1). The local
    `next build` works (the Amplify site-build failure is the adapter's, spec 4).
  - **Pending — interactive (not automatable here):** the real own-UI social
    round-trip (sign-in → Google → Finlux callback → JWT → data call → sign-out)
    needs a browser + Google login against preview, with the `NEXT_PUBLIC_AMPLIFY_*`
    env set and the dev server at `localhost:3000` (already in `trustedOrigins`).
    To be done manually; the final branded UX + app-wide gating are spec 4.
  - _Requirements: 1.2, 4.3, 5.1 · Design: Decision 4, Verification_

## Notes
- **Identity:** `sub` is canonical (= spec 1 `user_id`); server-asserted, never
  client-supplied. Never rebuild an environment's user pool with real data (it
  rotates every `sub`). Environments are isolated (different `sub` per env).
- **Trust boundary:** Amplify + RLS at the Data API, reached by **forwarding the
  JWT**. The agent's (spec 3) "JWKS guard" is at most optional fail-fast, not the
  authority — flagged for the spec 3 design.
- **Config is declarative** in `amplify.jsonc` `backend.auth` — the previous
  out-of-band `env edit` state is replaced; secrets are backend secret vars by
  key name, never committed.
- **Scope guard:** no email/password, registration, reset, password history, MFA,
  or other providers; no data schema (spec 1), no agent logic (spec 3), no final
  branded UI / app-wide session wiring (spec 4); `production` untouched.

## Implementation deltas (decided/discovered during implementation)
1. **`env.<name>.backend.auth` replaces, not merges** — a per-env override must
   repeat the full auth block, not just the delta (a `trustedOrigins`-only
   override left preview with no sign-in method). `env.preview` now repeats the
   Google-only block + `trustedOrigins`.
2. **Build-blocked auth apply** — the Next.js adapter site build fails
   (spec-4 concern) and aborts persisting the backend/auth phase of a `deploy`.
   Auth config is applied as a bridge via `env edit --auth-config`;
   `amplify.jsonc` stays the declarative source of truth and reconciles on the
   first successful site deploy.
3. **JWKS/OIDC available** — the backend exposes OIDC discovery + `jwks_uri`, so
   spec 3's optional guard *can* verify the JWT offline (recorded for spec 3).
4. **Two preview checks remain interactive** — repeat-sign-in `sub` stability and
   sign-out-invalidates-cookie need a real Google login; deferred to a manual
   preview run before a production cutover.

## Status
- Requirements: PM-owned (drafted, business level).
- Design: complete (Tech Lead), folding the Solution Architect's review.
- Tasks: **implemented — Backend (1–5 done, 6 partial) and Frontend (7–9 done,
  10 partial).** The only open items are the **interactive preview checks**
  (tasks 6 & 10): repeat-sign-in `sub` stability and `POST /auth/sign-out`
  cookie invalidation, which need a real Google login and a browser (not
  automatable here) and gate a future production cutover. Backend: declarative
  Google-only `backend.auth` + vars + `trustedOrigins` + `AUTH_CONTRACT.md`;
  Frontend: SDK wiring + a functional `/auth-harness` sign-in/out (lint/build/
  test green). Final branded UI + app-wide session wiring are spec 4.

Depends on: the settled v2 architecture; produces the identity that
`amplify-data-backend` (spec 1, implemented) consumes. Consumed by
`agent-service-strands-fargate` (spec 3) and `frontend-v2-rewire` (spec 4).
