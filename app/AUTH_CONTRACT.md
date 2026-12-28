# v2 Auth — session & token contract

Backend reference for spec 2 (`amplify-auth-cognito`). Consumed by the agent
(spec 3, `agent-service-strands-fargate`) and the frontend (spec 4,
`frontend-v2-rewire`). Authoritative source: the spec design; this file is the
engineer-facing summary.

## Sign-in method
- **Google account only.** Email/password, registration, reset, password history
  are not available in v2. Config is declarative in `app/amplify.jsonc`
  `backend.auth` (`emailAndPassword.enabled:false` + `socialProviders.google`),
  with credentials from Amplify backend vars `GOOGLE_CLIENT_ID` /
  `GOOGLE_CLIENT_SECRET` (never committed).

## Identity (the canonical user id)
- The user JWT carries fixed claims: `sub`, `email`, `email_verified`, `name`,
  `role`, `sid`, `iat`, `exp`, `iss`, `aud`.
- **`sub` is the canonical Finlux user id** — it equals `auth.uid()` in the Data
  API and therefore the spec-1 `user_id` column. It is server-asserted inside the
  signed token; **never trust a client-supplied user id**.
- `sub` is the Amplify user-pool's own id (not Google's); the pool links a Google
  login by **verified email**. Same Google account → same `sub` across sign-ins;
  **different `sub` per environment** (preview vs production have separate pools).
- Authorize only on `sub`/`role`. `name` is user-editable (display only).
  `email` is trustworthy only with `email_verified = true`.

## Session & tokens
- A **7-day session cookie**, exchanged at `GET /auth/token` for a **15-minute
  JWT**. **No refresh token.**
- **Keep usable:** on a `401` (expired JWT), call `GET /auth/token` once to mint a
  fresh JWT from the still-valid cookie and retry; fall back to a fresh sign-in
  only when the 7-day cookie has lapsed.
- **Bounded lifetime:** 15-min bearer token nested in a 7-day session.

## How consumers use it
- **Frontend (spec 4):** attach `Authorization: Bearer <15-min JWT>` + the
  publishable key as `apikey` to Data API and agent calls (token mode).
- **Agent (spec 3):** **forward the same user JWT** it received (+ `apikey`) on
  every `/rest/...` Data-API call. **The Data API + RLS is the authorization
  authority** — the agent is a token-forwarding proxy, not a validator. Any
  "JWKS guard" is at most optional fail-fast (well-formed + not-expired to save a
  Bedrock call); only if a reachable JWKS endpoint is confirmed may it verify the
  signature offline. Never cache a JWT across requests (15-min, no refresh);
  surface a mid-turn 401 as a retriable "session expired".
- **Never** use `service_role` (SigV4, bypasses RLS) for user data.

## Sign-out
- Do both: `POST /auth/sign-out` (needs a trusted `Origin`; the app origin must
  be in `trustedOrigins`) to end the session server-side, **and** discard the
  client's in-memory JWT/session. Discarding only the client token would leave
  the 7-day cookie alive.

## Endpoints (under the backend `AMPLIFY_BACKEND_URL`)
- `POST /auth/sign-in/social {provider:"google", callbackURL}` → returns Google's
  authorize URL; provider redirect is `<endpoint>/auth/callback/google`.
- `GET /auth/token` → exchange cookie for a 15-min JWT.
- `GET /auth/get-session` → current session.
- `POST /auth/sign-out` → end the session.
- Every `/auth` and `/rest` call sends the publishable key as `apikey` (not as
  `Authorization`).

## Trusted origins
- Amplify already trusts an environment's own hosted app URLs. `trustedOrigins`
  lists only origins Amplify does not host — currently `http://localhost:3000`
  in `preview` for local frontend dev. Production lists no localhost.

## OIDC / JWKS (for spec 3 offline verification)
Verified in `preview`/`develop`: the backend exposes OIDC discovery and a JWKS
endpoint, so the agent's optional guard **can verify the JWT offline** (not only
"well-formed + not expired"):
- OIDC discovery: `GET <backend-url>/.well-known/openid-configuration` → `200`.
- `issuer` (JWT `iss`): `https://develop-iiv4--finlux.backend.amplify.app`
  (per environment — the backend URL).
- `jwks_uri`: `<backend-url>/auth/jwks` → `200`.
- `authorization_endpoint`: `<backend-url>/auth/oauth2/authorize`.
Still, the **Data API + RLS remains the authority**; offline verification is
defense-in-depth / fail-fast, not the trust boundary. The `jwks_uri` and `iss`
are per-environment (preview vs production differ).

## Verified in preview (spec 2, task 6)
- Google social sign-in returns Google's authorize URL with the correct
  `client_id` and `redirect_uri` `<backend-url>/auth/callback/google` — Google is
  configured and the client/secret resolve. ✓
- Backend `READY`, Google still operational after moving config to declarative
  `amplify.jsonc` + applying `trustedOrigins` — pool not rebuilt. ✓
- OIDC discovery + JWKS available (above). ✓
- **Pending manual/interactive verification** (needs a real Google login, cannot
  be automated here): repeat-sign-in `sub` stability (check 1), and that
  `POST /auth/sign-out` invalidates the cookie (check 5). To be confirmed via the
  frontend harness (spec-2 frontend tasks) or a manual Google sign-in in preview.
