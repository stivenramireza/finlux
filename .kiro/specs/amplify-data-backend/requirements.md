# Requirements — Amplify Data Backend (business data in v2)

## Overview
This is **spec 1 (the foundation)** of Finlux's migration from v1.0.0 to v2.0.0.
It defines, **at the business level**, how the application's data must be stored
and protected in the new AWS Amplify Gen 3 architecture, and what each user must
be able to do with it.

The v2 migration is organized as four sibling specs, each carrying its own
context, requirements, design, and tasks (there is no separate umbrella/overview
document): `amplify-data-backend` (this one — the data), `amplify-auth-cognito`
(spec 2 — sign-in), `agent-service-strands-fargate` (spec 3 — the agent), and
`frontend-v2-rewire` (spec 4 — the frontend). The settled v2 architecture
decisions are recorded in each spec's own design where they apply.

Finlux is still the same product: an AI agent that brings clarity to the user's
personal finances based on the data the user **records themselves**. What changes
in v2 is where that data lives and how it is protected; what does **not** change
is the product promise or the business rules.

Scope of THIS spec: the business rules for the application's data —
**transactions**, **conversations**, and **messages** — their **per-user
ownership**, their **privacy**, and **which operations** a user can perform on
their own data. It is the foundation the other migration specs (2–4) depend on,
so it is agreed and built first.

> **Product Manager scope.** This document defines the business **what** and
> **why**. The technical decisions that make it real (database schema, column
> types, per-row isolation mechanism, access control, the data API's HTTP
> contract, migrations, indexes, auditing) belong to the **Tech Lead**,
> supported by the **Solution Architect**, and are documented in `design.md`
> and `tasks.md`. Where this document names a technology (Amplify, Cognito), it
> is only to situate the already-agreed v2 architecture decision, not to
> prescribe the implementation.

## Terminology (business)
- **User**: the authenticated person using Finlux. Their identity is handled by
  sign-in (spec 2, `amplify-auth-cognito`); here it only matters that every
  piece of data belongs to exactly one user.
- **Transaction**: an income or an expense the user records.
- **Conversation**: a chat thread between the user and the agent.
- **Message**: a single turn within a conversation, authored by the `user` or by
  the `agent`.
- **Ownership**: a piece of data is "the user's" when it belongs to that user;
  only its owner may see or change it.
- **Per-user isolation**: the guarantee that a user never reaches another user's
  data.

## Dependencies (consumed, not defined here)
- `amplify-auth-cognito` (spec 2) — provides the **user's identity** (sign-in
  with Google only). This spec assumes that, on every authenticated request, the
  system reliably knows **who** the user is; it does not define sign-in.

## Scope
In scope (business rules):
- What information Finlux keeps for each **transaction**, **conversation**, and
  **message**, and which fields are required.
- That each transaction and each conversation **belongs to a user**, and that
  each message belongs to a conversation (and therefore to its owner).
- Which **operations** a user can perform on **their own** data (record, read,
  correct, delete, as appropriate per data type).
- **Privacy and per-user isolation**: no one sees or changes another user's data,
  and the system does not even reveal whether another user's data exists.
- The business rules about the values: **money** is stored with exact precision
  (no rounding errors), the transaction **type** and the **currency** belong to
  closed sets, and a transaction's **date** is a calendar day.

Out of scope (other specs / non-goals / technical decisions):
- **Sign-in / user identity** → spec 2 (`amplify-auth-cognito`).
- **The agent service** (reasoning, tools, deployment) → spec 3
  (`agent-service-strands-fargate`).
- **Re-wiring the frontend** → spec 4 (`frontend-v2-rewire`).
- **Migrating v1 production data**: the 1.0.0 data is discarded; we start fresh.
- **The technical how**: concrete schema, types, per-row isolation mechanism,
  access control, data API contract, migrations, indexes, and auditing — all
  decided by the Tech Lead with the Solution Architect.
- **Multi-currency / conversion (FX)**: not modeled; each transaction keeps its
  own currency.
- **Moving real money or connecting to financial institutions** (product
  non-goal): Finlux only records data the user enters.

## Requirements

### Requirement 1 — What data Finlux keeps
**User story:** As a user, I want Finlux to consistently store what I record, so
that the agent can reason over my finances and my conversation history.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL keep each of the user's **transactions** with, at least: the
   **amount**, the **type** (income or expense), the **currency**, the **date**,
   and a **description**.
2. THE SYSTEM SHALL keep each of the user's **conversations** with, at least, a
   **title** and the information of when it was created and updated.
3. THE SYSTEM SHALL keep each **message** with its **author** (user or agent),
   its **content**, and the moment it was created, preserving the order of turns
   within the conversation.
4. THE SYSTEM SHALL record, for auditable data, when it was created and, where
   applicable, when it was updated.

### Requirement 2 — Business rules about the values
**User story:** As a user, I want my figures and categories stored accurately and
validly, so that I can trust what the agent tells me.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL store the **amount** with **exact monetary precision**,
   without floating-point rounding errors (consistent with v1, where money is
   never treated as an approximate decimal number).
2. THE SYSTEM SHALL accept as a transaction **type** only **income** or
   **expense**; IF a value outside that set is submitted, THEN THE SYSTEM SHALL
   reject it.
3. THE SYSTEM SHALL accept as a **currency** only **COP** or **USD**; IF a value
   outside that set is submitted, THEN THE SYSTEM SHALL reject it.
4. THE SYSTEM SHALL accept as a message **author** only **user** or **agent**.
5. THE SYSTEM SHALL treat a transaction's **date** as a **calendar day** (no
   time of day).
6. THE SYSTEM SHALL preserve the amount's precision and the date's day format
   end to end, so that what is recorded is exactly what is later read.

### Requirement 3 — Per-user ownership
**User story:** As a user, I want my data tied to my identity, so that it is
unambiguously mine.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL tie each **transaction** and each **conversation** to a
   single owning user.
2. THE SYSTEM SHALL tie each **message** to a conversation, so that its ownership
   derives from the ownership of that conversation.
3. WHEN a user records new data, THE SYSTEM SHALL assign ownership to **that
   authenticated user** and NOT to a user identifier sent by the client, so that
   no one can create data "on behalf of" someone else.

### Requirement 4 — What a user can do with their own data
**User story:** As a user, I want to manage my finances and my chat history, so
that I can record, review, and correct what is mine.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL allow the user, over their **own transactions**, to record
   them, read them, **correct** them, and **delete** them.
2. THE SYSTEM SHALL allow the user to create **conversations** and read them.
3. THE SYSTEM SHALL allow the user to create **messages** within their own
   conversations and read the messages of those conversations.
4. WHERE the user wants to review their history (transactions, conversations, or
   messages), THE SYSTEM SHALL let them **list it filtered and ordered**
   appropriately (e.g. transactions by type and by date range; conversations and
   messages by date), returning only their own data.
5. THE SYSTEM SHALL support reading potentially long histories in a usable way
   (without forcing everything to be fetched at once), always preserving per-user
   isolation.

### Requirement 5 — Privacy and isolation between users
**User story:** As a user, I want certainty that no one else can reach my
financial data or my chat history, so that my private information stays private.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL return to each user only **their own** data; under no
   circumstances SHALL one user's data appear in another user's context.
2. THE SYSTEM SHALL prevent a user from reading, correcting, or deleting another
   user's data, even when a valid identifier for that data is known.
3. WHEN a user references data that does not belong to them (it does not exist OR
   belongs to someone else), THE SYSTEM SHALL behave in a **non-disclosing** way:
   the result SHALL be indistinguishable from that of non-existent data, so the
   existence of other users' data is never revealed.
4. THE SYSTEM SHALL prevent a user from changing the owner of a piece of data (a
   transaction or conversation cannot be "transferred" to someone else).

### Requirement 6 — Security and trust (finance app)
**User story:** As the product owner, I want a defensible privacy posture, so
that moving Finlux to the new architecture does not weaken user trust.

Acceptance criteria (EARS):
1. THE SYSTEM SHALL treat all of this data (transactions, conversations, and
   messages) as **sensitive personal information** and protect it both at rest
   and in transit.
2. THE SYSTEM SHALL keep the **non-disclosing** posture described in Requirement
   5 as a first-class privacy guarantee.
3. THE SYSTEM SHALL NOT store secrets, tokens, or credentials alongside this
   business data.
4. THE SYSTEM SHALL preserve the **product non-goals**: this data only reflects
   what the user records; the system neither models nor enables real-money
   movement or connections to financial institutions.

> **Business note on v2.** The v2 migration decides that v2 relies on the
> platform's encryption at rest and on per-user isolation, and **drops** the
> application-level encryption with a blind index that v1 had. This is an
> already-made architecture decision (a settled v2 architecture decision); at the
> business level, the requirement that remains is this Requirement 6: the data is
> private, isolated per user, and the posture is non-disclosing. **How** that is
> achieved is for the Tech Lead to define.

### Requirement 7 — Alignment with the product and the migration
**User story:** As a developer of the following specs, I want these rules to fit
the rest of the migration, so that I build on a coherent base.

Acceptance criteria (EARS):
1. THE implementation SHALL align with the settled v2 migration architecture
   decisions (recorded in this spec's design and its sibling specs) and with the
   product rules in `.kiro/steering/product.md` (clarity, agency, trust, and the
   non-goals).
2. THE set of rules in this spec SHALL be sufficient for the **agent service**
   spec (spec 3) and the **frontend** spec (spec 4) to know what they may read
   and write on the user's behalf, without reintroducing other users' data or
   out-of-scope capabilities.

## Delegation to the Tech Lead (design.md and tasks.md)
With these business requirements settled, authoring of `design.md` and
`tasks.md` is **delegated to the Tech Lead**, supported by the **Solution
Architect**. The technical decisions to resolve there (which this document
deliberately leaves open) include, at minimum:

- The concrete **schema** for the transactions, conversations, and messages
  tables (names, columns, types, primary keys, and indexes), following the
  project's conventions.
- The **ownership and per-row isolation mechanism** (how each row is tied to the
  authenticated user and how the database guarantees that only its owner reaches
  it) that satisfies Requirements 3 and 5, including the non-disclosing posture.
- The per-operation **access control** (what each kind of request may attempt)
  that realizes Requirement 4 without opening data to anyone it should not.
- The **data API contract** that the agent service (spec 3) and the frontend
  (spec 4) will consume: which operations it exposes, how the amount and date
  travel, what filters/order/pagination it supports, and explicit confirmation
  that all access to user data is done **on the user's behalf** (never with a
  role that bypasses isolation).
- The **migration management** (versioned creation of the schema together with
  its access rules in the same change) and the **verification strategy** proving
  that per-user isolation actually holds before reaching production.
- The **technical representation** of monetary precision, the closed sets for
  type/currency/author, and the date as a calendar day (Requirements 1 and 2).

## Status
- Requirements (business): **rewritten and settled (Product Manager)** — ready
  for review.
- Design (`design.md`): **pending — delegated to the Tech Lead** (architecture),
  informed by the Solution Architect.
- Tasks (`tasks.md`): **pending — delegated to the Tech Lead**, after the design.

Depends on: `amplify-auth-cognito` (spec 2 — provides the user's identity). It is
the foundation of `agent-service-strands-fargate` (spec 3) and
`frontend-v2-rewire` (spec 4).
