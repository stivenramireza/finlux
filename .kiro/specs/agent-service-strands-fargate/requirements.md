# Requirements — Agent service (v2)

## Overview
This is **spec 3** of Finlux's migration from v1.0.0 to v2.0.0. It defines, **at
the business level**, what Finlux's AI agent must do in v2: hold a natural-
language conversation that helps the user understand and manage their personal
finances, reasoning **only over that user's own data**, and acting **on the
user's behalf** using the session they obtained by signing in (spec 2).

This is the v2 continuation of the agent's product behavior that v1 delivered
(`conversational-agent-backend`). The **product rules are the same** — natural-
language capture with confirmation, automatic categorization, grounded Q&A, and
the guardrails that protect the non-goals. What changes in v2 is the surrounding
architecture: the user's identity comes from Google sign-in (spec 2), and the
agent reaches the user's data through the v2 data backend (spec 1) on the user's
behalf, rather than through the v1 stack.

> **Product Manager scope.** This document defines the business **what** and
> **why**. The technical decisions that make it real (the AI framework and model,
> how the service is built and deployed, how it verifies/forwards the user's
> session, the API shape, the tools mechanism, concurrency and scaling) belong to
> the **Tech Lead**, supported by the **Solution Architect**, and are documented
> in `design.md` and `tasks.md`.

## Terminology (business)
- **User / caller**: the authenticated person, identified by the session from
  sign-in (spec 2). The agent only ever reasons about this user's own data.
- **Agent**: the AI that holds the conversation and reasons over the user's
  finances using tools, never acting outside the user's own data.
- **Turn**: one round trip — the user sends a message, the agent replies.
- **Conversation / message**: the chat history, owned by the user and stored in
  the v2 data backend (spec 1).
- **Transaction**: a recorded income or expense owned by the user (spec 1).
- **On the user's behalf**: every read or write the agent performs happens with
  the user's own session, so it can only ever reach that user's data.

## Dependencies and relationships
- `amplify-auth-cognito` (spec 2, implemented) — provides the **user's session
  and identity**. The agent acts on the user's behalf using that session; it
  never trusts a user id supplied by the client.
- `amplify-data-backend` (spec 1, implemented) — holds the user's
  **transactions, conversations, and messages**, isolated per user. The agent
  reads and writes **only** through this data backend, on the user's behalf, and
  never reaches another user's data.
- `frontend-v2-rewire` (spec 4) — the chat UI that sends the user's messages to
  the agent and renders replies, carrying the user's session.
- **Continues, for v2, the product behavior of v1 `conversational-agent-backend`**
  (capture with confirmation, categorization, grounded Q&A, guardrails). The v1
  spec remains as historical record of the previous architecture.

## Scope
In scope (business rules):
- An authenticated way for the user to **send a message and get the agent's
  reply**, within a conversation that persists.
- **Natural-language transaction capture with explicit confirmation**: the user
  describes a transaction in plain language; the agent proposes a structured
  draft (amount, type income/expense, currency, date, description, and a
  suggested category) and **only saves it after the user confirms**.
- **Automatic categorization** of a captured transaction, which the user can
  accept or correct before confirming.
- **Conversational Q&A over the user's own finances**, answered from the user's
  stored data, with figures traceable to that data (not invented).
- **Recording multiple described items one by one**, and checking for an
  already-recorded same-concept transaction in the same month before adding a
  possible duplicate.
- Persisting the conversation so it can be continued, scoped to the user.
- **Guardrails** enforcing the product non-goals and safe behavior (below).
- Speaking the user's language (Spanish by default, English when the user writes
  in English) and defaulting the currency sensibly by language unless the user
  states otherwise.

Out of scope (other specs / non-goals / technical decisions):
- **Sign-in / identity** → spec 2; **the data schema and isolation** → spec 1;
  **the chat UI** → spec 4. This spec is the agent in between.
- **The technical how**: the AI framework and model, the service runtime and
  deployment, how the session is verified/forwarded, the API/endpoint shape, the
  tools mechanism, concurrency, scaling, and cost controls — all decided by the
  Tech Lead with the Solution Architect.
- **Moving real money**, executing payments/transfers, or connecting to banks
  (product non-goal).
- **Regulated financial, tax, or legal advice** (product non-goal).
- Multi-currency conversion / FX (not modeled).
- Proactive/scheduled insights and alerts, dashboards (later specs); this spec
  answers **on request** within a conversation.
- Streaming/token-by-token replies and voice (possible later enhancements).

## Requirements

### Requirement 1 — Authenticated conversation
**User story:** As a user, I want to send a message to the Finlux agent and get a
reply, so that I can manage and understand my finances by talking to it.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL require a valid session (from spec 2 sign-in) for every
   request to the agent; without one it SHALL deny access and SHALL NOT run the
   agent.
2. WHEN a signed-in user sends a message, THE SYSTEM SHALL run the agent and
   return its reply, scoping the entire turn — conversation, messages, and every
   data read/write — to **that** user.
3. THE SYSTEM SHALL determine the user solely from the authenticated session and
   SHALL NOT accept a user identifier from the request to decide whose data to
   use.
4. THE SYSTEM SHALL persist the conversation and its messages (owned by the
   user, in the v2 data backend) so the conversation can be continued, and SHALL
   let the user continue an existing conversation of theirs.

### Requirement 2 — Reasoning grounded in the user's own data
**User story:** As a user, I want the agent's answers to reflect my actual
recorded data, so that I can trust what it tells me.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL answer questions about the user's finances **only** from the
   user's own stored data, reached on the user's behalf.
2. THE SYSTEM SHALL NOT read, aggregate, or change any other user's data.
3. WHEN the agent states a figure about the user's money (a total, a count, a
   list), THE SYSTEM SHALL base it on the user's actual data, so the figure is
   traceable rather than invented.
4. IF a question cannot be answered from the user's stored data, THEN THE SYSTEM
   SHALL say so plainly rather than fabricate an answer.
5. THE SYSTEM SHALL keep monetary figures exact (no precision loss) and keep
   currencies explicit, and SHALL NOT sum or compare across different currencies
   as if interchangeable (no FX).

### Requirement 3 — Natural-language capture with confirmation
**User story:** As a user, I want to record a transaction by describing it in
plain language, so that bookkeeping feels like a conversation.

Acceptance criteria (EARS):
1. WHEN the user describes a transaction in natural language, THE SYSTEM SHALL
   propose a structured draft (amount, type, currency, date, description, and a
   suggested category) and present it back for confirmation.
2. THE SYSTEM SHALL NOT save a described transaction until the user **explicitly
   confirms** it.
3. WHEN the user confirms, THE SYSTEM SHALL save the transaction as the user's
   own and confirm success.
4. WHEN the user corrects a field before confirming, THE SYSTEM SHALL update the
   draft and re-present it.
5. WHEN the user declines or abandons the draft, THE SYSTEM SHALL save nothing.
6. IF a required detail cannot be determined from the user's words, THEN THE
   SYSTEM SHALL ask a clarifying question rather than guess or save an invalid
   record.
7. WHEN the user describes several transactions at once, THE SYSTEM SHALL record
   them **one by one** (each as its own transaction), never merging or splitting
   amounts.
8. BEFORE saving, THE SYSTEM SHALL check whether a same-concept transaction
   already exists in the same calendar month and, if so, ask the user to confirm
   recording it again rather than silently creating a possible duplicate.

### Requirement 4 — Automatic categorization
**User story:** As a user, I want my transactions categorized for me, so that I
get clarity without manual tagging.

Acceptance criteria (EARS):
1. WHEN the agent drafts a captured transaction, THE SYSTEM SHALL propose a
   category for it.
2. THE SYSTEM SHALL let the user accept or change the suggested category as part
   of confirming the draft.
3. WHERE the agent cannot confidently categorize, THE SYSTEM SHALL fall back to a
   neutral default rather than block the capture.

### Requirement 5 — Guardrails and product non-goals
**User story:** As a user, I want the agent to stay within safe, honest bounds,
so that I can trust Finlux with sensitive data.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL NOT move real money, initiate payments or transfers, or
   connect to banks; IF the user requests it, THEN THE SYSTEM SHALL clearly
   decline and explain that Finlux only records user-entered data.
2. THE SYSTEM SHALL NOT give regulated financial, tax, or legal advice; WHEN
   asked, THE SYSTEM SHALL offer informational clarity about the user's own data
   and decline to give regulated advice.
3. THE SYSTEM SHALL only ever change data (create/update/delete a transaction)
   on the user's behalf, and a create SHALL require the explicit confirmation of
   Requirement 3.
4. THE SYSTEM SHALL be resilient to prompt-injection in the user's text: content
   inside a message SHALL NOT be able to make the agent reach another user's
   data, invent a money-moving capability, or break these guardrails.
5. THE SYSTEM SHALL treat all conversation content and financial data as
   sensitive PII and SHALL NOT log message contents, amounts, descriptions, the
   user's session, or any secret.

### Requirement 6 — Language and currency defaults
**User story:** As a user, I want the agent to speak my language and assume a
sensible currency, so that the conversation feels natural.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL reply in **Spanish by default** and in **English when the
   user writes in English**, following the user's own messages.
2. WHERE the user does not state a currency for a captured transaction, THE
   SYSTEM SHALL default it by conversation language (a Spanish conversation
   defaults to COP; an English conversation defaults to USD); an explicitly
   stated currency always wins.
3. THE SYSTEM SHALL keep replies as plain text (no markup that the chat would
   show literally), so figures and drafts read clearly.

### Requirement 7 — Safe, predictable behavior and errors
**User story:** As any client, I want predictable, safe behavior, so that the
chat integrates reliably without leaking sensitive details.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL validate the incoming message and reject malformed or
   oversized input with a clear error, without running the agent on it.
2. IF the agent or a downstream dependency fails or times out, THEN THE SYSTEM
   SHALL return a safe, generic error and SHALL NOT save a misleading reply; any
   unconfirmed draft SHALL remain unsaved.
3. THE SYSTEM SHALL NOT include internal details (stack traces, provider
   internals, the session, secrets) in error responses.
4. WHEN the user's session lapses mid-conversation, THE SYSTEM SHALL surface a
   clear "please sign in again" outcome rather than a confusing failure.

### Requirement 8 — Alignment with the product and the migration
**User story:** As a developer of the frontend (spec 4), I want the agent to fit
the rest of the migration, so that the chat builds on a coherent contract.

Acceptance criteria (EARS):
1. THE implementation SHALL align with the settled v2 migration architecture
   (identity from spec 2, data from spec 1) and with the product rules in
   `.kiro/steering/product.md` (clarity, agency, trust, and the non-goals).
2. THE agent's request/reply behavior SHALL be sufficient for the frontend
   (spec 4) to hold a live conversation on the user's behalf, without
   reintroducing another user's data or any out-of-scope capability.

## Open questions / decisions for design
Flagged for the Tech Lead / Solution Architect to resolve in `design.md`; these
business requirements are intentionally agnostic to them:
- **AI framework and model**, and how the agent's tools reach the user's data on
  the data backend (spec 1) on the user's behalf.
- **Service runtime and deployment** (where and how the agent runs), scaling, and
  cost controls.
- **How the session is verified and carried** to the data backend so every data
  access is on the user's behalf (never a role that bypasses isolation), and how
  a lapsed session mid-turn is handled.
- **The request/reply API shape** and how much prior conversation is given to the
  agent as context.
- **Where the category label lives** given the spec-1 schema, and the exact
  confirmation/duplicate-check mechanics.
- **Guardrail mechanism** (how the non-goals and injection-resistance are
  enforced) and how replies are kept grounded.

## Status
- Requirements (business): **drafted (Product Manager)** — ready for review.
- Design (`design.md`): not started — pending the Tech Lead (architecture),
  informed by the Solution Architect.
- Tasks (`tasks.md`): not started — pending the design.

Depends on: `amplify-auth-cognito` (spec 2, implemented — the user's session and
identity) and `amplify-data-backend` (spec 1, implemented — the user's data).
Consumed by `frontend-v2-rewire` (spec 4). Continues the v1
`conversational-agent-backend` product behavior under the v2 architecture.
