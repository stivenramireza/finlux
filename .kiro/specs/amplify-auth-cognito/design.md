# Design — Sign-in with Google (Cognito)

> Authored by the Tech Lead, folding the Solution Architect's identity-architecture
> review for Amplify Gen 3. Authoritative for implementation; the Backend and
> Frontend Engineers implement against it. Realizes the **business** requirements
> the PM settled in `requirements.md` (PM-owned, unchanged). **spec 2** of the v2
> migration.

## Goal
Let a Finlux user sign in **with their Google account only**, producing an
authenticated session whose identity (`sub`) is the canonical per-user id that
the data backend (spec 1) already keys rows to (`user_id = auth.uid() = sub`) and
that the agent (spec 3) forwards to act on the user's behalf. No Finlux-managed
email/password, registration, reset, or password history in v2.

## Tech context (verified against the skill + the live app)
- Amplify Gen 3, Region **us-east-2**, one app `finlux`, environments `preview`
  (branch `develop`) + `production`. Spec 1 is implemented: `transactions`/
  `conversations`/`messages` with `user_id text DEFAULT auth.uid()` + owner-only
  RLS, served by the PostgREST Data API (`apikey` + `Authorization: Bearer
  <JWT>`).
- **The user JWT carries fixed claims** `sub, email, email_verified, name, role,
  sid, iat, exp, iss, aud`. In SQL, `auth.uid()` = `sub` (text). **`sub` is
  therefore the canonical Finlux user id** — identical to spec 1's `user_id`.
- **Sessions:** a **7-day session cookie** exchanged at `GET /auth/token` for a
  **15-minute JWT**; **no refresh token**. On a `401` (expired JWT), re-exchange
  the cookie for a fresh JWT and retry.
- **Google sign-in:** `POST /auth/sign-in/social {provider:"google",
  callbackURL}` returns Google's authorize URL; the provider redirect is
  `<endpoint>/auth/callback/google`.
- **Auth config** lives declaratively in `amplify.jsonc` `backend.auth`
  (`emailAndPassword.enabled:false` + `socialProviders.google`). **Today the
  repo's `amplify.jsonc` has NO `backend.auth` block** — the live Google-only
  config was applied out-of-band via `env edit` during spec-1 work. This design
  moves it into `amplify.jsonc` (reproducible, versioned).
- Every `/auth` and `/rest` call sends the publishable key as `apikey`; a server
  call to `/auth` needs a trusted `Origin`. `trustedOrigins` lists origins
  Amplify does not host.

## Decisions

### Decision 1 — `sub` is the canonical identity (= spec 1 `user_id`)
Treat the Amplify JWT **`sub`** as the one canonical Finlux user id; it already
equals `auth.uid()` and therefore spec 1's `user_id`. It is server-asserted
inside the signed token, never client-supplied (Req 3.2, 3.3). The `sub` is the
**Amplify user-pool's own** identifier, not Google's; the pool links a Google
login to its user record by the **verified email**. First Google sign-in creates
the pool user (no separate registration — Req 2.1); the same Google account signs
in to the **same** `sub` thereafter (Req 2.2, 2.3).

Operational invariants (write into runbooks; they protect existing data):
- **Never tear down / recreate the auth backend (user pool) of an environment
  that holds real data** — a rebuild rotates every `sub` and orphans all spec-1
  rows (RLS then hides them; the user sees an empty account). Treat the Google
  provider config as modify-in-place, never drop-and-recreate.
- **Environments are isolated:** the same Google account yields **different**
  `sub`s in `preview` vs `production` (separate pools). Tokens and test data are
  not portable across environments. This is correct and desired.
- Email-change re-linking is a known edge case, **not handled in v2**.

Must-verify in `preview` (see "Verification"): repeat-sign-in `sub` stability,
and that declaring `backend.auth` reconciles the live config **without**
recreating the pool.

### Decision 2 — The agent service forwards the JWT; it is NOT the auth authority
The authorization boundary is **Amplify + RLS at the Data API**, not the agent.
The agent (spec 3, external to Amplify on AWS Lambda) receives the user's JWT
from the frontend and **forwards the same JWT** (+ `apikey`) on every `/rest/...`
call; Amplify verifies it and applies RLS with `auth.uid() = sub`. A forged or
expired token is rejected **by the Data API**, so the agent cannot reach anyone's
data with a bad token even if it never validates one itself.

- **Correction to the historical README's "JWKS guard":** it is **not** the trust
  boundary. The agent MAY run a cheap, optional guard that checks the token is a
  well-formed JWT and not past `exp` — purely to **fail fast and save a Bedrock
  call** on a dead token, not to make a security decision. **Only if** a reachable
  JWKS/`iss`/`aud` endpoint is confirmed for Amplify's user JWTs may that guard
  also verify the signature offline; otherwise it stays at "well-formed + not
  expired" and the Data API remains authoritative. This is a note for the spec 3
  design; this spec only has to **produce a standard signed JWT** and document
  its `iss`/`aud`/claims so spec 3 can decide.
- **No token caching across requests** (15-min JWT, no refresh): the agent
  forwards the token the request arrived with; a turn that outlives 15 min may
  see the Data API return 401 mid-turn and should surface a retriable "session
  expired" (spec 3 constraint, flagged).

### Decision 3 — Declarative `backend.auth` in `amplify.jsonc` (Google-only)
Add a root `backend.auth` block; stop relying on out-of-band `env edit`:
```jsonc
{
  "name": "finlux",
  "backend": {
    "auth": {
      "emailAndPassword": { "enabled": false },        // Google-only (Req 1.4)
      "socialProviders": {
        "google": {
          "clientId": "${env:GOOGLE_CLIENT_ID}",
          "clientSecret": "${env:GOOGLE_CLIENT_SECRET}"
        }
      },
      "trustedOrigins": [ /* per-env; see below */ ]
    }
  },
  "deploy": { /* unchanged */ },
  "env": { "preview": { /* overrides */ }, "production": { /* overrides */ } }
}
```
- **Secrets:** `GOOGLE_CLIENT_SECRET` is a **backend secret variable**
  (`${env:...}`), set per environment via Amplify's secret mechanism, **never
  committed**. `GOOGLE_CLIENT_ID` is not secret but is also referenced via
  `${env:...}` so it can differ per environment. Document both by **key name
  only** in a committed example (Req 6.2).
- **One Google OAuth client per environment** (separate id/secret for
  `preview` vs `production`) to isolate blast radius; this is why `clientId` is
  templated too.
- **Root block carries the structural config**; `env.*` overrides carry only
  what differs per environment (`trustedOrigins`, and the `${env:...}` values if
  per-env clients). Do not duplicate the whole block.
- **`trustedOrigins` per environment:** `preview` lists the preview app URL(s)
  **and** `http://localhost:3000` (so engineers run the SDK flow locally against
  the preview backend); `production` lists only the production app URL(s), no
  localhost. Enumerate the real hostnames from the deployed environment — do not
  hard-code guesses.
- **Google console (manual, out-of-band):** the Google OAuth client's
  "Authorized redirect URIs" must include the exact Amplify callback
  `<auth-endpoint>/auth/callback/google` for each environment. This is a checklist
  task, not something `amplify.jsonc` can do.
- **First declarative deploy must reconcile** the hand-applied config **without
  recreating the pool** (Decision 1 invariant) — verify in preview.

### Decision 4 — Own Finlux sign-in screen + SDK (token mode), not the hosted page
Use an **own branded Finlux screen with a "Continue with Google" button** calling
the SDK `auth.signIn.social({ provider: "google", callbackURL })`, in **token
mode** — not the Managed Sign-in Page. Rationale: Req 5.1 wants the experience to
**feel like Finlux**; the only Finlux-rendered surface is a button + redirect (the
credential entry is on Google's consent screen either way), so "own UI" costs
almost nothing and keeps the brand, whereas the hosted page is off-brand Amplify
chrome. Flow:
1. Finlux sign-in screen (branded card, "Continue with Google").
2. Click → `auth.signIn.social({provider:"google", callbackURL:<finlux callback>})`
   → `POST /auth/sign-in/social` → browser redirected to Google.
3. Google consent → redirect to `<endpoint>/auth/callback/google`.
4. Amplify completes the exchange, sets the **7-day session cookie**, redirects
   back to the app's `callbackURL`.
5. App exchanges the cookie at `GET /auth/token` for a **15-min JWT**, attached as
   `Authorization: Bearer` to Data API and agent calls.

**Token mode** (not cookie mode) because the two JWT-verifying consumers — the
Amplify Data API and the **off-Amplify, cross-origin** agent service (Lambda)
— both want a Bearer JWT. The Next.js SSR-vs-client boundary for where the token
is held/attached is **spec 4's** detail; the *mode* decision is fixed here.

### Decision 5 — Session lifetime & sign-out (bounded, usable)
Realizes Req 4 as **two nested bounds**: the **15-min JWT** bounds how long a
leaked bearer token is useful; the **7-day cookie** bounds the overall session
before a fresh Google sign-in is required. Contract (consumed by specs 3/4):
- **Keep usable:** lazy re-exchange — on a `401`, call `GET /auth/token` to mint a
  fresh 15-min JWT from the still-valid cookie and retry once; only when the 7-day
  **cookie** has lapsed does the user fall back to a hard sign-in.
- **Sign-out (Req 4.2/4.3):** do **both** — `POST /auth/sign-out` (needs a trusted
  `Origin`, so the app origin must be in `trustedOrigins`) to end the session
  server-side, **and** discard the client's in-memory JWT/session. Discarding only
  the client token would leave the 7-day cookie alive (a later `GET /auth/token`
  could mint a new JWT), which would not truly end the session.
- Must-verify in preview: after `POST /auth/sign-out`, `GET /auth/token` no longer
  mints a JWT.

### Decision 6 — Backend/Frontend split, and the spec 2 ↔ spec 4 boundary
To avoid duplicating sign-in UI with spec 4 (`frontend-v2-rewire`), the rule is
**functional (spec 2) vs. final branded (spec 4)**:
- **Spec 2 — Backend Engineer** owns the identity capability itself: the
  declarative `backend.auth` block, the Google OAuth client + secret-var wiring
  per env, the Google-console redirect-URI checklist, `trustedOrigins`, the
  reconcile-without-pool-rebuild deploy, the documented **session/token contract**
  (15-min JWT, `GET /auth/token` re-exchange, `POST /auth/sign-out`, claims with
  `sub` canonical), and the preview empirical checks.
- **Spec 2 — Frontend Engineer** owns a **thin, functional** harness only: a
  "Continue with Google" button wired to `auth.signIn.social`, callback handling,
  obtaining the JWT, and a functional sign-out — **minimal/placeholder styling**,
  just enough to prove the end-to-end identity flow and hand specs 3/4 a real
  session.
- **Spec 4** owns the **final branded** sign-in screen (the green-bordered Finlux
  card, error/retry states, accessibility — Req 5), app-wide routing/gating, where
  the token lives in the Next.js SSR/client boundary, and the 401-reexchange
  plumbing wired across the app.

**Boundary rule (write it down):** *spec 2 delivers a working but unstyled
sign-in/sign-out that establishes the canonical identity and the documented token
contract; spec 4 replaces the placeholder UI with the final branded experience and
wires session handling across the app.*

### Decision 7 — AWS "new experience" constraints
No blocker. The **Google OAuth client is global** (lives in Google Cloud,
region-independent); what is environment-bound is the **Amplify auth endpoint /
callback URI**, which must be registered in the Google client per environment
(Decision 3). Region **us-east-2** is confirmed for Gen 3 auth (spec 1 confirmed
the paired data backend there). End-user Google sign-ins are **user-pool users,
not AWS principals**, so managed-IAM / "team member" rules don't touch them.
Must-verify: the Amplify secret-var mechanism for `GOOGLE_CLIENT_SECRET` and the
`backend.auth` deploy both succeed under the managed-IAM project model in preview.

## Configuration (`.env.example` / secret vars, names only)
Document by key name only (values never committed):
```
GOOGLE_CLIENT_ID=        # Google OAuth client id (per environment)
GOOGLE_CLIENT_SECRET=    # Google OAuth client secret (backend secret var; per environment)
```
`GOOGLE_CLIENT_SECRET` is set as an Amplify **backend secret** per environment;
`GOOGLE_CLIENT_ID` likewise referenced via `${env:...}`.

## Verification — empirical checks in `preview`/`develop` (us-east-2)
These gate the design and cannot be settled from the repo. Run them in preview
before any `production` cutover:
1. **Repeat-sign-in `sub` stability** — same Google account → identical `sub`
   across sign-out/sign-in (blocks Req 2.2/2.3). *The single most important check.*
2. **No pool rebuild on declaring config** — moving auth into `amplify.jsonc` and
   deploying reconciles the live config **without** recreating the pool / rotating
   `sub`s.
3. **JWKS availability (for spec 3's optional guard)** — decode a real preview
   JWT, read `iss`, probe for a reachable JWKS/well-known endpoint; record whether
   offline verification is available. Not a blocker for spec 2.
4. **Own-UI social flow** — `auth.signIn.social({provider:"google", callbackURL})`
   round-trips back to the Finlux app callback and the cookie then mints a 15-min
   JWT (no forced Amplify-hosted page).
5. **Sign-out invalidates the cookie** — after `POST /auth/sign-out` (trusted
   Origin), `GET /auth/token` no longer mints a JWT.
6. **Per-env secrets & `trustedOrigins`** — distinct `GOOGLE_CLIENT_ID/SECRET` and
   `trustedOrigins` deploy and work; enumerate the real preview app origin(s) and
   the exact Google callback URI, and register the callback in the Google console.
7. **Cross-env `sub` divergence** — same Google account → different `sub` in
   preview vs production (expected; confirm so nobody assumes portability).

## Out of scope (restated)
Email/password, registration, reset, password history, MFA, other social
providers (spec is Google-only); the data schema/isolation (spec 1); the agent's
use of the session (spec 3); the final branded frontend + app-wide session wiring
(spec 4); any real-money movement or regulated advice (product non-goals).

## Notes to the Product Manager (requirements reconciliation, PM-owned)
1. **Req 3 trust mechanism:** satisfied by the agent **forwarding the JWT to the
   Data API** (Amplify + RLS is the authority), not by the agent independently
   authorizing. Flagged so spec 3 isn't framed around a "JWKS guard as the trust
   boundary."
2. **Req 4 concrete numbers:** "bounded lifetime" is realized as a **15-min JWT
   nested in a 7-day session cookie** (platform defaults, not freely tunable
   without checking). Confirm the PM is comfortable with these.

## Status
- Requirements (business): settled (PM).
- Design: **complete (Tech Lead)**, folding the Solution Architect's review.
  Seven empirical checks are listed for preview before production.
- Tasks (`tasks.md`): written (Tech Lead) against this design.

Depends on: the settled v2 architecture; produces the identity that
`amplify-data-backend` (spec 1, implemented) consumes. Consumed by
`agent-service-strands-fargate` (spec 3) and `frontend-v2-rewire` (spec 4).
