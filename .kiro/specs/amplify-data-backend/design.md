# Design — Amplify Data Backend (business data in v2)

> Authored by the Tech Lead, folding the Solution Architect's data-architecture
> proposal for Amplify Gen 3. It is authoritative for implementation and
> realizes the **business** requirements the PM settled in `requirements.md`
> (which are PM-owned and unchanged). This is **spec 1 (the foundation)** of the
> v2 migration: the v2 data layer that specs 2–4 build on. The v2 migration has
> no separate framework/overview document — each sibling spec carries its own
> context; the settled architecture decisions relevant to the data layer are
> recorded in this design where they apply.
>
> **Status: implemented & verified** against the cloud `preview`/`develop`
> branch (Region `us-east-2`). This document was updated to match what was
> actually built; the key differences from the original proposal are:
> the owner column is named **`user_id`** (text), not `owner_id`; **`amount` is
> `numeric(19,2)`** and the Data API returns it as a **JSON number** (not a
> string); **`conversations` and `messages` are immutable** (grant `select,
> insert` only — no update/delete); **`updated_at` exists only on
> `transactions`**, kept by a **per-table** trigger function; and migrations were
> applied via the **cloud `preview` branch** (Docker-free), not the local stack.

## Goal
Stand up Finlux's v2 data backend on **AWS Amplify Gen 3** (managed PostgreSQL):
three tables — `transactions`, `conversations`, `messages` — that any user can
operate **only over their own data**, with **per-user isolation enforced in the
database** so the exact same data API can be consumed safely by the frontend
(spec 4) and by the Fargate agent service (spec 3), always **on the user's
behalf** (the user's Cognito JWT), never with a role that bypasses isolation.
No v1 data is migrated; we start fresh.

## Tech context & architecture decision (verified)
- **Amplify Gen 3, managed Postgres, SQL + versioned migrations + RLS by hand.**
  In Gen 3 the schema *is* the ordered set of SQL files under `migrations/`
  (there is no Gen-2-style declarative `a.model(...)` that generates tables and
  `allow.owner()` rules). A table in `public` becomes reachable over the
  **PostgREST-compatible Data API** (`<backend-url>/rest/<table>`) as soon as its
  migration `grant`s access — the **same** REST surface the browser and the
  agent call. We therefore model with SQL/DDL + RLS, not a declarative model.
  Rationale: it matches how this project already reasons (v1 used versioned
  migrations), it gives the fine-grained, non-disclosing RLS and the
  message→conversation ownership inheritance we need, and it yields a stable
  HTTP API the external Fargate agent can consume.
- **Isolation moves from the app layer to the database.** In v1,
  `TransactionsService` enforced ownership with `WHERE userId = …`. In v2, the
  data API is PostgREST directly over the tables (no NestJS service, no DTOs, no
  `class-validator` in front of it), so **Row-Level Security (RLS) is the
  enforcement** — which is exactly what lets an external agent use the same API
  safely.
- **Continuity of business rules with v1** (verified against
  `agent/src/transactions/entities/transaction.entity.ts` and the chat
  entities): money is exact `numeric` (never float) — **`numeric(19,2)` in v2**,
  returned by the Data API as a **JSON number**; `type`/`currency`/`author` are
  closed **Postgres enums**; `date` is a calendar-day `date`; messages are
  immutable; `messages → conversations` cascades on delete; indexes on
  `(user_id, date)` and `(conversation_id, created_at)`.

### Infra-dependent points — confirmed during implementation
These needed a live Amplify Gen 3 backend; all confirmed against the app
(Region `us-east-2`, plan FREE):
1. **Gen 3 migration file convention** — `migrations/<14-digit
   timestamp>_<description>.sql` created via `local migration create` (not the
   v1 TypeORM style). Adopted.
2. **FK to the Cognito user** — Gen 3 exposes `auth."user"(id)`, so
   `user_id text ... references auth."user"(id) on delete cascade` works and is
   used (user deletion cascades their rows).
3. **Region availability** — Amplify Gen 3 with a data backend is available in
   the project Region `us-east-2`.
4. **`updated_at` maintenance** — kept by a `before update` trigger. In v2 it is
   needed **only on `transactions`** (the only mutable table), with a **per-table**
   trigger function `transactions_set_updated_at()` (`set search_path = ''`,
   `pg_catalog.now()`). `conversations` and `messages` are immutable and have no
   `updated_at`.

## Data model (SQL schema)
Naming keeps the project convention: `snake_case` plural tables; `pk_<table>`,
`fk_<table>_<ref>`, `idx_<table>_<cols>`; `created_at`/`updated_at` are
`timestamptz`.

### Value representations (Req 1, 2)
- **`amount` (money)** — `numeric(19,2)` (exact decimal, no float). At most 2
  decimals; the Data API (PostgREST) serializes it as a **JSON number** (e.g.
  `19154667.5`), and clients send a number too. A `CHECK (amount > 0)` keeps it
  strictly positive (the sign lives in `type`); scale ≤ 2 is enforced by
  `numeric(19,2)`. (PostgREST returns `numeric` as a JSON number by default;
  since amounts are bounded to 2 decimals and realistic finance magnitudes, a
  number is exact for our range — we do not stringify it.)
- **`type` / `currency` / `role` (closed sets)** — Postgres enum types
  `transaction_type` (`income`|`expense`), `transaction_currency` (`COP`|`USD`),
  `message_role` (`user`|`agent`). Continuity with v1, and a value outside the
  set is rejected by the database (Req 2.2/2.3/2.4) — the Data API surfaces it as
  a `400`. (Trade-off: adding a value later is an `ALTER TYPE … ADD VALUE`
  migration; the domain is stable.)
- **`date` (calendar day)** — `date` (no time-of-day); PostgREST serializes
  `YYYY-MM-DD` (Req 2.5, 2.6). An impossible day is rejected by the type.

### `transactions`
| Column | Type | Notes |
|--------|------|-------|
| `id` | `uuid` PK `DEFAULT gen_random_uuid()` | `pk_transactions` |
| `user_id` | `text NOT NULL DEFAULT auth.uid()` | owner = Cognito `sub` (see RLS); **`text`**, not `uuid` |
| `amount` | `numeric(19,2) NOT NULL` `CHECK (amount > 0)` | exact decimal, returned as a JSON number |
| `type` | `transaction_type NOT NULL` | `income`\|`expense` |
| `currency` | `transaction_currency NOT NULL` | `COP`\|`USD` |
| `date` | `date NOT NULL` | calendar day |
| `description` | `text` (nullable) | free text; **no app-level encryption in v2** |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | |
| `updated_at` | `timestamptz NOT NULL DEFAULT now()` | kept by the per-table trigger |

Indexes: `idx_transactions_user_id_date` on `(user_id, date DESC)` (newest-day
listing + per-owner); `idx_transactions_user_id_type` on `(user_id, type)` for
the type filter. `transactions` is the only mutable table (full CRUD), so it
carries `updated_at` + a `transactions_set_updated_at()` trigger.

### `conversations`
| Column | Type | Notes |
|--------|------|-------|
| `id` | `uuid` PK `DEFAULT gen_random_uuid()` | `pk_conversations` |
| `user_id` | `text NOT NULL DEFAULT auth.uid()` | owner |
| `title` | `text` (nullable) | may be derived from the first message |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | |

Index: `idx_conversations_user_id_created_at` on `(user_id, created_at DESC)`.
**Immutable (create/read only), so no `updated_at`** and no trigger.

### `messages`
| Column | Type | Notes |
|--------|------|-------|
| `id` | `uuid` PK `DEFAULT gen_random_uuid()` | `pk_messages` |
| `conversation_id` | `uuid NOT NULL` FK → `conversations(id)` `ON DELETE CASCADE` | `fk_messages_conversation` |
| `role` | `message_role NOT NULL` | `user`\|`agent` (author) |
| `content` | `text NOT NULL` | turn text |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | preserves turn order |

Index: `idx_messages_conversation_id_created_at` on `(conversation_id,
created_at)`. **No `user_id` on `messages`** — ownership derives from the
conversation via the FK and the RLS EXISTS policy (Decision below), keeping a
single source of truth for the owner.

## Decisions

### Decision 1 — Ownership column bound to the authenticated user
`user_id text NOT NULL DEFAULT auth.uid()` on `transactions` and
`conversations`. It **must be `text`**: `auth.uid()` returns the Cognito `sub`
as `text`; a `uuid` column would fail to compare against it. This is the
deliberate break from v1 (where `user_id` was `uuid`): **in v2 the user id is a
`text` `sub`**, but the column keeps the v1 name `user_id`. The
`DEFAULT auth.uid()` makes the **server** assign the owner from the JWT on
INSERT, so the client never sends `user_id` (Req 3.3).

### Decision 2 — Per-operation RLS (owner-only), non-disclosing by construction
RLS is enabled on every table, with **one policy per operation**, each
`TO authenticated`, using `(select auth.uid())` (wrapped, evaluated once per
statement; `user_id` is indexed). For `transactions` (`conversations` is the
same minus update/delete):
- `select` / `delete`: `USING ((select auth.uid()) = user_id)`.
- `insert`: `WITH CHECK ((select auth.uid()) = user_id)`.
- `update`: `USING ((select auth.uid()) = user_id)` **and**
  `WITH CHECK ((select auth.uid()) = user_id)` — the `WITH CHECK` is what
  **prevents reassigning the owner** (Req 5.4): a `PATCH` that tries to change
  `user_id` fails the check.
- `grant` only the operations each table allows (transactions: all four;
  conversations: `select, insert`) **to `authenticated`** — **no grant to
  `anon`**, so there is no access without a session.

**Non-disclosing posture (Req 5.3) is emergent, not extra logic:** a read of an
id that is someone else's or non-existent both return `[]`; an update/delete of
such an id both affect **0 rows**; a disallowed insert returns a generic
`409 WRITE_CONFLICT`. "Not found" and "not owned" are indistinguishable. (Spec 4
maps a `[]` get-by-id to a generic 404 for the user.)

### Decision 3 — `messages` inherit ownership from their conversation
`messages` has no `user_id`; its policies use EXISTS against `conversations`:
- `select`: `USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id =
  messages.conversation_id AND c.user_id = (select auth.uid())))`.
- `insert`: the same predicate as `WITH CHECK`, so a user can only add messages
  to **their own** conversations (Req 4.3); inserting into someone else's
  conversation fails → `409`.
- `grant select, insert … to authenticated;` only — **no update/delete**:
  messages are immutable turns (continuity with v1), so even the owner cannot
  mutate a turn through the API.

### Decision 4 — Data API contract (consumed by the agent and the frontend)
PostgREST-compatible Data API at `<AMPLIFY_BACKEND_URL>/rest/<table>`. Both the
backend URL and the **publishable** key are injected per deployment — never
hard-coded, never constructed by hand.
- **Every call sends** `apikey: <publishable key>` (without it → `401`, even
  with a valid Bearer) **and** `Authorization: Bearer <user JWT>` → role
  `authenticated`, with `auth.uid()` = the user's `sub`. **The server resolves
  the owner from the JWT**; the client never sends `user_id` (Req 3.3). The
  publishable key is not a secret; alone it only grants `anon` (which has no
  grants here).
- **Never `service_role` for user data.** `service_role` is a SigV4-signed
  request that **bypasses RLS**; it is for admin server work only. The agent must
  **never** use it (it would break isolation). This is a hard rule.
- **Operations exposed** (by the grants/policies above):
  - `transactions`: `GET` (list & by-id), `POST`, `PATCH ?id=eq.<uuid>`,
    `DELETE ?id=eq.<uuid>` — **full CRUD** (Req 4.1).
  - `conversations`: `GET` (list & by-id), `POST` — **create/read only**
    (immutable: no update/delete, Req 4.2).
  - `messages`: `GET` (by `conversation_id`), `POST` — **read/create only**
    (immutable: no update/delete, Req 4.3).
- **Values on the wire**: `amount` is a JSON **number** (≤2 decimals) in and
  out; `date` is `YYYY-MM-DD`. The server ignores/rejects a client `user_id`
  (default on insert; `WITH CHECK` on update).
- **Filter / order / pagination** (PostgREST syntax, Req 4.4/4.5): e.g.
  `?type=eq.expense`, `?date=gte.2025-01-01&date=lte.2025-01-31`,
  `?conversation_id=eq.<uuid>`; `?order=date.desc` /
  `?order=created_at.desc|asc`; **pagination is required for long histories** —
  a read returns at most 1000 rows regardless of `limit=`, so page with
  `limit=`+`offset=` plus a stable `order=` (Req 4.5). Writes use
  `Prefer: return=representation`; a `[]` from `PATCH`/`DELETE` is **not** success
  — it is the non-disclosing "filtered everything" signal.
- **The agent (spec 3) consumes this same API, forwarding the user's JWT.** The
  Fargate agent receives the user's JWT from the frontend and **forwards it** on
  every `/rest/...` call (`apikey` + `Authorization: Bearer <same user JWT>`), so
  all its reads/writes happen with the user's identity and RLS bounds it
  automatically. Transport is plain HTTP (PostgREST). Whether it uses the Amplify
  Gen 3 client SDK (with a forwarded JWT) or direct `fetch` is decided in spec 3;
  direct `fetch` is the likely default for a stateless token-forwarding service.
  **Confirm in spec 3:** that the SDK can use an already-issued (forwarded) JWT
  rather than logging in itself; that `AMPLIFY_BACKEND_URL` + publishable key can
  be provided to the container as env (not secrets); and that the agent forwards
  the request's current token (never caches a stale one — user JWTs are
  short-lived).

### Decision 5 — No app-level encryption in v2 (framework decision)
v1 encrypted `description`/`content` (AES-256-GCM + email blind index). v2
**drops** that and relies on the platform's encryption at rest + RLS isolation
(Req 6; a settled v2 architecture decision). So `description` and `content` are
plain `text`. Upside: the agent can filter/reason over those texts (opaque in v1
SQL).
Accepted: confidentiality depends on platform + RLS, not an app key. No secrets/
tokens are stored beside this data (Req 6.3) — the model has nowhere to put them.

### Decision 6 — No DTO/validation layer; domain rules live in the DB
Because the surface is PostgREST (no NestJS controllers in front), domain rules
beyond the column type are enforced as DB constraints: `CHECK (amount > 0)`, the
enums for the closed sets, and `date` for a real calendar day. Any richer rule a
caller needs (e.g. normalization) belongs to the agent service (spec 3), not
here.

## Migrations & deployment (schema + policies together)
**Hard Gen 3 rule:** each new table carries, in the **same** migration file, its
DDL, indexes, `enable row level security`, the per-operation policies, and the
`grant`. (No grant → `42501`; RLS on without a policy → reads `[]`, inserts
`409`.) Never "fix" access by disabling RLS, `USING (true)` on private data, or
`SECURITY DEFINER`.

Migration files (Gen 3 `migrations/<timestamp>_<desc>.sql`, applied in order):
1. `20261228004139_create_transactions_table.sql` — enums + table +
   `CHECK (amount > 0)` + indexes + `updated_at` + per-table trigger + RLS + 4
   policies + grant (full CRUD).
2. `20261228004147_create_conversations_table.sql` — table + index + RLS + 2
   policies + `grant select, insert` (immutable; no `updated_at`).
3. `20261228004149_create_messages_table.sql` — `message_role` enum + table + FK
   cascade + index + RLS + 2 policies (EXISTS) + `grant select, insert`.

Gen 3 has **no down migrations** (revert = a new forward migration) and
**already-applied files are immutable** (editing → `checksum_mismatch`). Apply
locally with `local migration apply` (Docker stack) and to the cloud with
`deploy -e <env>`. Note for future evolutions: `deploy` applies destructive SQL
without prompting, and an app rollback does **not** revert the database.

### Decision 7 — Migrations are hand-written SQL; no auto-apply from code
A natural question (carried over from v1's TypeORM `migration:generate`): can the
migration be generated automatically from code? In Amplify Gen 3 the answer is a
deliberate **no auto-apply**, with a narrow "generate the SQL only" option:
- **The schema is the ordered set of SQL files in `migrations/`** — the only SQL
  any command applies. A schema change is always a **new file** created with
  `aws amplifygen3 local migration create --description "…"`, then
  `local migration apply` (local) / `deploy -e <env>` (cloud). There is **no**
  command that diffs a model and mutates the database for you.
- **An ORM must never apply the schema.** `drizzle-kit push`/`migrate`,
  `prisma migrate dev`/`db push`, and TypeORM `synchronize` all change the local
  DB directly and that schema **never deploys** — they are forbidden here.
- **You may use an ORM to *generate the SQL* and paste it into a migration
  file.** `drizzle-kit generate` or `prisma migrate diff --script` can emit the
  DDL; put that SQL into a file `local migration create` makes (the CLI only
  accepts `<14-digit-timestamp>_<description>.sql` names — a drizzle-kit
  `0000_<name>.sql` fails with `naming_error`). Introspection tools get a
  short-lived `DATABASE_URL` for one command
  (`DATABASE_URL=$(aws amplifygen3 local db token --output text --query data.uri)
  npx drizzle-kit pull`); never put that URL in `.env` for app code.
- **Decision for this spec: write the SQL by hand.** The three tables are small
  and stable, and — crucially — the part that carries this spec's value (the
  **RLS policies, grants, and non-disclosing posture**, plus the EXISTS
  inheritance for `messages` and the `WITH CHECK` owner guard) is **not**
  produced by any ORM generator; it is hand-authored either way. A generator
  would only scaffold columns/indexes, so it adds a dependency and a token dance
  for little gain. If a future, larger schema makes generation worthwhile, the
  "generate SQL → paste into a `local migration create` file → review RLS by
  hand → apply" path above is the sanctioned way; auto-applying from an ORM is
  not.

## Verification — isolation must be proven through the Data API
**Direct SQL does not test RLS:** `local db query` / `db query` run as
`amplify_admin`, which **bypasses RLS**. Prove isolation **through the Data API
with two real test users** (disposable, never real):
1. Sign up users A and B; obtain each one's JWT.
2. **Positive:** A `POST`s a transaction (`Prefer: return=representation`) → the
   row's `user_id` equals A's `sub` (which A never sent); A reads, `PATCH`es,
   and lists it with filters + pagination.
3. **Isolation:** B `GET`s A's id → `[]` (identical to a random uuid →
   non-disclosing); B `PATCH`/`DELETE`s A's id → `[]`/0 rows; B `POST`s trying to
   set `user_id = A` → `409`; A `PATCH`es moving its row to B's `user_id` →
   `409` (fails `WITH CHECK`) — ownership cannot be transferred (Req 5.4); for
   `conversations`, an owner `PATCH`/`DELETE` → `403` (no grant — immutable); for
   `messages`, B `POST`s into A's `conversation_id` → `409`, and `GET`s A's
   conversation messages → `[]`.
4. **No session:** `apikey` only (role `anon`, no grants) → no access.
5. **Lint:** `local db lint --level error` reports no `rls_disabled_in_public`;
   `--level performance` catches `auth_rls_initplan` (a bare `auth.uid()` instead
   of `(select …)`) and duplicate permissive policies; CI runs `--fail-on error`.
6. **Cleanup:** delete each test row by `id` (never an unfiltered `delete`/
   `truncate`) and each test user by email.
This battery is part of the tasks and runs against `preview` before `production`.

## Break/continue vs v1 (explicit, for implementers)
**Continues:** `amount` an exact `numeric` (no float); Postgres enums
`transaction_type`/`transaction_currency`/`message_role`; `date` as `date`;
messages immutable (`select`/`insert` only); `messages → conversations` cascade;
indexes on `(user_id, date)` and `(conversation_id, created_at)`; strict per-user
isolation and the non-disclosing posture; the `user_id` column name.
**Breaks:** `user_id` type `uuid` → `text` (Cognito `sub` via `auth.uid()`);
`amount` scale `numeric(19,4)` → **`numeric(19,2)`**, returned as a JSON number;
isolation moves from the service layer to the DB (RLS); **conversations are now
immutable too** (create/read only); no own `users` table, no app encryption, no
blind index; no DTO/`class-validator` (domain rules become CHECK constraints or
live in the agent); migrations move from TypeORM `*.ts` (with `down`) to
immutable Gen 3 SQL files (no `down`); `updated_at` kept only on `transactions`.

## AWS environment (new AWS experience)
Single assigned Region, managed IAM, nothing cross-Region. Amplify Gen 3 (hosting
+ data backend + its managed Postgres) are **regional** — everything lives in the
project Region `us-east-2`; this design needs no multi-Region/replication/
multi-Region KMS, so there is no conflict. Encryption at rest is platform-provided
in that Region (the basis for Decision 5). This spec needs **no special IAM**: the
Data API is reached with `apikey` + user JWT, not IAM. Gen 3 data backend
availability in `us-east-2` is confirmed.

## Out of scope (restated)
Sign-in / identity (spec 2); the agent's reasoning/tools/deployment (spec 3);
frontend wiring (spec 4); migrating v1 data; multi-currency/FX; any real-money
movement or bank connection (product non-goal).

## Status
- Requirements (business): settled (PM).
- Design: **complete and aligned with the implementation (Tech Lead)**, folding
  the Solution Architect's proposal. The infra-dependent points are confirmed
  (Region `us-east-2`, FK to `auth."user"`, migration convention, trigger
  approach). Updated to match what was built: `user_id` column, `amount
  numeric(19,2)` as a JSON number, immutable `conversations`/`messages`,
  `updated_at` only on `transactions`.
- Tasks (`tasks.md`): **all 8 complete — implemented and verified** against the
  cloud `preview`/`develop` branch.

Depends on: `amplify-auth-cognito` (spec 2 — provides the user identity /
`auth.uid()`). Foundation of `agent-service-strands-fargate` (spec 3) and
`frontend-v2-rewire` (spec 4).
