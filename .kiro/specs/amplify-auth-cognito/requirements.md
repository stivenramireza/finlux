# Requirements — Sign-in with Google (Cognito)

## Overview
This is **spec 2** of Finlux's migration from v1.0.0 to v2.0.0. It defines, **at
the business level**, how a user signs in to Finlux in v2: **with their Google
account only**. There is no Finlux-managed email/password, no self-service
registration, no password reset, and no password history — all of that is
replaced by signing in through Google.

In v2 the identity that results from signing in is what ties every piece of the
user's data to them: the data backend (spec 1, `amplify-data-backend`) isolates
each user's transactions, conversations, and messages by that identity, and the
agent service (spec 3) acts **on the user's behalf** using the session the user
obtains here. So this spec is the source of **who the user is** for the rest of
v2.

> **Product Manager scope.** This document defines the business **what** and
> **why**. The technical decisions that make it real (how Google sign-in is
> configured, the exact shape and claims of the user's session token, how
> services verify it, token lifetimes, the sign-in UI mechanics) belong to the
> **Tech Lead**, supported by the **Solution Architect**, and are documented in
> `design.md` and `tasks.md`. Where this document names a technology (Google,
> Cognito, Amplify), it is only to situate the already-agreed v2 architecture
> decision, not to prescribe the implementation.

## Terminology (business)
- **User**: the person using Finlux. In v2 their identity is their Google
  account.
- **Sign in**: the act of proving who the user is by authenticating with Google,
  which results in an authenticated session.
- **Session**: the authenticated state after signing in, which lets the user
  reach their own data for a limited time.
- **Sign out**: ending the authenticated session on the current device.
- **Identity**: the stable reference to a user that the rest of v2 uses to tie
  data to its owner (consumed by spec 1 and spec 3; not redefined here).

## Dependencies and relationships
- `amplify-data-backend` (spec 1, implemented) — **consumes** the identity this
  spec establishes to isolate each user's data. This spec must provide a stable
  per-user identity for that isolation to work.
- `agent-service-strands-fargate` (spec 3) — will **consume** the user's session
  to act on the user's behalf against the data backend. This spec must produce a
  session the agent can rely on.
- `frontend-v2-rewire` (spec 4) — will present the sign-in experience and use
  the session for all calls. This spec defines what that experience must offer.
- **Supersedes, for v2, the v1 `user-authentication` behavior** (email/password
  registration, login, password policy) and makes the v1 `password-reset` and
  `password-history` features **not applicable** in v2 (Google owns the
  credential). The v1 specs remain as historical record of the previous
  architecture.

## Scope
In scope (business rules):
- Letting a user **sign in with their Google account** and reach their own data.
- Establishing an **authenticated session** on success, and ending it on **sign
  out**.
- Providing a **stable identity** for each user that the rest of v2 uses to tie
  data to its owner and keep users isolated.
- **First-time vs returning** users: a first-ever Google sign-in makes the user
  known to Finlux; later sign-ins recognize the same user.
- A clear, safe **sign-in experience** aligned with the Finlux brand and the
  product's trust principle.
- Keeping the user's session usable for a bounded time and requiring a fresh
  sign-in afterward.

Out of scope (other specs / non-goals / technical decisions):
- **The data schema and per-user isolation** → spec 1 (`amplify-data-backend`).
- **The agent service** (how it uses the session to reach data) → spec 3.
- **The frontend wiring** (routes, screens, where the session is stored on the
  client) → spec 4; this spec states what the experience must achieve, not how
  the UI is built.
- **Email/password sign-in, self-service registration, password reset, password
  history, MFA setup** — not part of v2 (Google owns the credential). If any is
  ever wanted, it is a separate future decision.
- **Other social providers** (Apple, Microsoft, etc.) — v2 is Google-only; more
  providers are a future decision.
- **The technical how**: Cognito/Amplify configuration, the token format and its
  claims, verification mechanism, token lifetimes, and sign-in UI mechanics —
  all decided by the Tech Lead with the Solution Architect.
- **Any real-money movement or regulated advice** (product non-goals,
  unaffected).

## Requirements

### Requirement 1 — Sign in with Google
**User story:** As a user, I want to sign in to Finlux with my Google account,
so that I can access my finances without creating or remembering another
password.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL let a user sign in using their **Google account** as the
   only sign-in method.
2. WHEN a user completes Google sign-in successfully, THE SYSTEM SHALL establish
   an authenticated session for that user.
3. IF Google sign-in does not complete (the user cancels, denies access, or it
   fails), THEN THE SYSTEM SHALL leave the user unauthenticated and SHALL show a
   clear, safe message without exposing internal details.
4. THE SYSTEM SHALL NOT offer a Finlux-managed email/password sign-in, a
   self-service registration form, or a password-reset flow in v2.

### Requirement 2 — First-time and returning users
**User story:** As a new user, I want my first Google sign-in to set me up
automatically, so that I can start using Finlux immediately; and as a returning
user, I want to be recognized as the same person.

Acceptance criteria (EARS):
1. WHEN a user signs in with Google for the first time, THE SYSTEM SHALL make
   that user known to Finlux without any separate registration step.
2. WHEN a user who has signed in before signs in again with the same Google
   account, THE SYSTEM SHALL recognize them as the **same** user, so their
   existing data is theirs again.
3. THE SYSTEM SHALL represent each user with a **stable identity** that does not
   change between sign-ins, so the rest of v2 can reliably tie data to its owner.

### Requirement 3 — Identity for the rest of v2
**User story:** As the product owner, I want sign-in to produce an identity the
data backend and the agent can trust, so that each user only ever reaches their
own data.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL provide, as a result of a successful sign-in, an
   authenticated session that unambiguously identifies the current user to the
   rest of v2.
2. THE identity SHALL be sufficient for the data backend (spec 1) to isolate the
   user's data and for the agent (spec 3) to act **on the user's behalf**,
   without any part of v2 having to trust a user identifier supplied by the
   client.
3. THE SYSTEM SHALL ensure a user cannot present themselves as another user
   through the sign-in result.

### Requirement 4 — Session lifetime and sign-out
**User story:** As a user, I want my session to last a reasonable time and to be
able to sign out, so that my access is convenient but not indefinite.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL keep the authenticated session valid for a **bounded**
   period; AFTER it lapses, THE SYSTEM SHALL require the user to sign in again to
   continue.
2. WHEN the user signs out, THE SYSTEM SHALL end the authenticated session on
   the current device and return the user to the signed-out state.
3. AFTER signing out, THE SYSTEM SHALL require a fresh Google sign-in to reach
   the user's data again.

### Requirement 5 — Sign-in experience (brand and trust)
**User story:** As a user, I want the sign-in screen to feel like Finlux and be
trustworthy, so that I feel safe connecting my Google account.

Acceptance criteria (EARS):
1. THE sign-in experience SHALL present a clear way to sign in with Google and
   SHALL reuse the Finlux brand presentation, consistent with
   `.kiro/steering/product.md` (clarity, trust).
2. THE sign-in experience SHALL be accessible and understandable, and SHALL NOT
   promise out-of-scope capabilities (moving money, regulated financial advice).
3. WHERE sign-in fails, THE experience SHALL offer a clear, non-technical way to
   try again.

### Requirement 6 — Privacy, security, and non-disclosure
**User story:** As a user, I want signing in with Google to keep my account and
data safe, so that moving Finlux to Google sign-in does not weaken trust.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL treat the user's identity and session as sensitive, and
   SHALL NOT log or expose the session token or any secret used to integrate
   with Google.
2. THE SYSTEM SHALL keep any credentials needed to integrate with Google out of
   the source code and documented only by key name, consistent with the project
   security baseline.
3. THE SYSTEM SHALL preserve the privacy posture of the rest of v2: a user only
   ever reaches their own data, and the existence of other users' data is never
   revealed (the isolation itself is enforced in spec 1; this spec must not
   undermine it).
4. THE SYSTEM SHALL NOT collect or store more personal information from Google
   than is necessary to identify the user and run Finlux.

### Requirement 7 — Alignment with the product and the migration
**User story:** As a developer of the following specs, I want sign-in to fit the
rest of the migration, so that specs 3 and 4 build on a coherent identity.

Acceptance criteria (EARS):
1. THE implementation SHALL align with the settled v2 migration architecture
   decisions (Google-only sign-in; the session consumed by the data backend and
   the agent) and with the product rules in `.kiro/steering/product.md`.
2. THE session this spec produces SHALL be sufficient for the **agent service**
   (spec 3) and the **frontend** (spec 4) to identify the user and act on their
   behalf, without reintroducing a Finlux-managed password or exposing other
   users' data.

## Open questions / decisions for design
Flagged for the Tech Lead / Solution Architect to resolve in `design.md`; these
business requirements are intentionally agnostic to them:
- **Session token shape and claims**: the exact token the user's session yields,
  the stable identifier claim it carries, and how it maps to the data backend's
  notion of the user (spec 1 ties data to the user identity).
- **How services verify the session**: how the agent (spec 3) and the data
  backend trust the session without a shared secret, and how the frontend
  (spec 4) attaches it to requests.
- **Token lifetime(s)**: the concrete bounded lifetime(s) of the session and any
  refresh behavior, balancing convenience and the finance-app security posture.
- **Google integration configuration**: the Google credentials needed, where
  they live (by key name, never committed), and the allowed origins/redirects.
- **Sign-in UI mechanics**: a hosted sign-in page vs an in-app button and the
  redirect flow — the user-facing shape is spec 4's, informed by this decision.
- **Sign-out semantics**: whether sign-out only discards the client session or
  also ends it with the provider, given the bounded lifetime.

## Status
- Requirements (business): **drafted (Product Manager)** — ready for review.
- Design (`design.md`): not started — pending the Tech Lead (architecture),
  informed by the Solution Architect.
- Tasks (`tasks.md`): not started — pending the design.

Depends on: the settled v2 migration architecture. Consumed by
`amplify-data-backend` (spec 1, implemented — needs this identity to isolate
data), `agent-service-strands-fargate` (spec 3) and `frontend-v2-rewire`
(spec 4).
