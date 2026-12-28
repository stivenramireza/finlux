# Design — Amplify Data Backend (business data in v2)

> Authored by the Tech Lead, folding the Solution Architect's data-architecture
> proposal for Amplify Gen 3. It is authoritative for implementation and
> realizes the **business** requirements the PM settled in `requirements.md`
> (which are PM-owned and unchanged). This is **spec 1 (the foundation)** of the
> v2 migration: the v2 data layer that specs 2–4 build on. The v2 migration has
> no separate framework/overview document — each sibling spec carries its own
> context; the settled architecture decisions relevant to the data layer are
> recorded in this design where they apply.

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
  entities): money is `numeric(19,4)` carried as a **string**; `type`/`currency`/
  `author` are closed **Postgres enums**; `date` is a calendar-day `date`;
  messages are immutable; `messages → conversations` cascades on delete; indexes
  on `(owner, date)` and `(conversation_id, created_at)`.

### Open points to confirm before/while implementing (infra-dependent)
These need a live Amplify Gen 3 backend and cannot be settled from the repo. The
Backend/DevOps engineer confirms them during task 1 and records the outcome; the
decisions below state the default taken if the answer is "no".
1. **Gen 3 migration file convention** — expected `migrations/<14-digit
   timestamp>_<description>.sql` created via `local migration create`, *not* the
   v1 TypeORM style (`1730000000000-InitialSchema.ts`). Adopt the Gen 3
   convention.
2. **FK to the Cognito user** — whether Gen 3 exposes `auth."user"(id)` so
   `owner_id` can `references auth."user"(id) on delete cascade` (user deletion
   cascades their rows). If unavailable, `owner_id text NOT NULL DEFAULT
   auth.uid()` **without** an FK (RLS still enforces isolation; we only lose the
   user-delete cascade).
3. **Region availability** — that Amplify Gen 3 with a data backend is available
   in the project's single assigned Region (new-AWS-experience constraint:
   single Region, nothing cross-Region). A missing capability here is an
   architecture blocker to surface before specs 2–4.
4. **`updated_at` maintenance** — PostgREST has no app logic, so `updated_at`
   must be kept by a DB trigger (default: a `before update` trigger setting
   `updated_at = now()`).

## Data model (SQL schema)
Naming keeps the project convention: `snake_case` plural tables; `pk_<table>`,
`fk_<table>_<ref>`, `idx_<table>_<cols>`; `created_at`/`updated_at` are
`timestamptz`.

### Value representations (Req 1, 2)
- **`amount` (money)** — `numeric(19,4)` (exact decimal, no float; identical to
  v1). PostgREST serializes `numeric` as a JSON **string**, so amount travels as
  a string end to end (Req 2.1, 2.6); clients must also send it as a string.
  A `CHECK (amount > 0)` keeps it strictly positive (the sign lives in `type`);
  scale ≤ 4 is enforced by `numeric(19,4)`.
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
| `owner_id` | `text NOT NULL DEFAULT auth.uid()` | owner = Cognito `sub` (see RLS); **`text`**, not `uuid` |
| `amount` | `numeric(19,4) NOT NULL` `CHECK (amount > 0)` | exact decimal string |
| `type` | `transaction_type NOT NULL` | `income`\|`expense` |
| `currency` | `transaction_currency NOT NULL` | `COP`\|`USD` |
| `date` | `date NOT NULL` | calendar day |
| `description` | `text` (nullable) | free text; **no app-level encryption in v2** |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | |
| `updated_at` | `timestamptz NOT NULL DEFAULT now()` | kept by trigger |

Indexes: `idx_transactions_owner_id_date` on `(owner_id, date DESC)` (newest-day
listing + per-owner); `idx_transactions_owner_id_type` on `(owner_id, type)` for
the type filter (may be unified into `(owner_id, type, date DESC)` if the query
pattern justifies it).

### `conversations`
| Column | Type | Notes |
|--------|------|-------|
| `id` | `uuid` PK `DEFAULT gen_random_uuid()` | `pk_conversations` |
| `owner_id` | `text NOT NULL DEFAULT auth.uid()` | owner |
| `title` | `text` (nullable) | may be derived from the first message |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | |
| `updated_at` | `timestamptz NOT NULL DEFAULT now()` | kept by trigger |

Index: `idx_conversations_owner_id_created_at` on `(owner_id, created_at DESC)`.

### `messages`
| Column | Type | Notes |
|--------|------|-------|
| `id` | `uuid` PK `DEFAULT gen_random_uuid()` | `pk_messages` |
| `conversation_id` | `uuid NOT NULL` FK → `conversations(id)` `ON DELETE CASCADE` | `fk_messages_conversation` |
| `role` | `message_role NOT NULL` | `user`\|`agent` (author) |
| `content` | `text NOT NULL` | turn text |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | preserves turn order |

Index: `idx_messages_conversation_id_created_at` on `(conversation_id,
created_at)`. **No `owner_id` on `messages`** — ownership derives from the
conversation via the FK and the RLS EXISTS policy (Decision below), keeping a
single source of truth for the owner. (If profiling later shows the EXISTS is
costly, denormalizing `owner_id` onto `messages` is a reversible optimization.)

## Decisions

### Decision 1 — Ownership column bound to the authenticated user
`owner_id text NOT NULL DEFAULT auth.uid()` on `transactions` and
`conversations`. It **must be `text`**: `auth.uid()` returns the Cognito `sub`
as `text`; a `uuid` column would fail to compare against it. This is the
deliberate break from v1 (where `user_id` was `uuid`): **in v2 the user id is a
`text` `sub`**. The `DEFAULT auth.uid()` makes the **server** assign the owner
from the JWT on INSERT, so the client never sends `owner_id` (Req 3.3). We rename
`user_id` → `owner_id` to read naturally in the policies.

### Decision 2 — Per-operation RLS (owner-only), non-disclosing by construction
RLS is enabled on every table, with **one policy per operation**, each
`TO authenticated`, using `(select auth.uid())` (wrapped, evaluated once per
statement; `owner_id` is indexed). For `transactions` (identical for
`conversations`):
- `select` / `delete`: `USING ((select auth.uid()) = owner_id)`.
- `insert`: `WITH CHECK ((select auth.uid()) = owner_id)`.
- `update`: `USING ((select auth.uid()) = owner_id)` **and**
  `WITH CHECK ((select auth.uid()) = owner_id)` — the `WITH CHECK` is what
  **prevents reassigning the owner** (Req 5.4): a `PATCH` that tries to change
  `owner_id` fails the check.
- `grant select, insert, update, delete … to authenticated;` — **no grant to
  `anon`**, so there is no access without a session.

**Non-disclosing posture (Req 5.3) is emergent, not extra logic:** a read of an
id that is someone else's or non-existent both return `[]`; an update/delete of
such an id both affect **0 rows**; a disallowed insert returns a generic
`409 WRITE_CONFLICT`. "Not found" and "not owned" are indistinguishable. (Spec 4
maps a `[]` get-by-id to a generic 404 for the user, keeping the
indistinguishability at the presentation layer.)

### Decision 3 — `messages` inherit ownership from their conversation
`messages` has no `owner_id`; its policies use EXISTS against `conversations`:
- `select`: `USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id =
  messages.conversation_id AND c.owner_id = (select auth.uid())))`.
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
  the owner from the JWT**; the client never sends `owner_id` (Req 3.3). The
  publishable key is not a secret; alone it only grants `anon` (which has no
  grants here).
- **Never `service_role` for user data.** `service_role` is a SigV4-signed
  request that **bypasses RLS**; it is for admin server work only. The agent must
  **never** use it (it would break isolation). This is a hard rule.
- **Operations exposed** (by the grants/policies above):
  - `transactions`: `GET` (list & by-id), `POST`, `PATCH ?id=eq.<uuid>`,
    `DELETE ?id=eq.<uuid>` — full CRUD (Req 4.1).
  - `conversations`: `GET` (list & by-id), `POST` (Req 4.2). No PATCH/DELETE for
    now (added later via a new migration if renaming/deleting is wanted).
  - `messages`: `GET` (by `conversation_id`), `POST` (Req 4.3). No update/delete.
- **Values on the wire**: `amount` is a JSON **string** in and out; `date` is
  `YYYY-MM-DD`. The server ignores/rejects a client `owner_id` (default on
  insert; `WITH CHECK` on update).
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

Suggested files (Gen 3 `migrations/<timestamp>_<desc>.sql`, applied in order):
1. `_create_transaction_enums.sql` — `transaction_type`, `transaction_currency`
   (may live with the first table).
2. `_create_transactions.sql` — table + enums + indexes + `CHECK (amount > 0)` +
   `updated_at` trigger + RLS + 4 policies + grant.
3. `_create_conversations.sql` — table + index + `updated_at` trigger + RLS + 4
   policies + grant.
4. `_create_messages.sql` — `message_role` enum + table + FK cascade + index +
   RLS + 2 policies (EXISTS) + `grant select, insert`.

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
   row's `owner_id` equals A's `sub` (which A never sent); A reads, `PATCH`es,
   and lists it with filters + pagination.
3. **Isolation:** B `GET`s A's id → `[]` (identical to a random uuid →
   non-disclosing); B `PATCH`/`DELETE`s A's id → `[]`/0 rows; B `POST`s trying to
   set `owner_id = A` → `409`; A `PATCH`es moving its row to B's `owner_id` →
   `409` (fails `WITH CHECK`) — ownership cannot be transferred (Req 5.4); for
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
**Continues:** `amount` `numeric(19,4)` as a string; Postgres enums
`transaction_type`/`transaction_currency`/`message_role`; `date` as `date`;
messages immutable (`select`/`insert` only); `messages → conversations` cascade;
indexes on `(owner, date)` and `(conversation_id, created_at)`; strict per-user
isolation and the non-disclosing posture.
**Breaks:** user id `uuid` → `text` (`owner_id` = Cognito `sub` via
`auth.uid()`); isolation moves from the service layer to the DB (RLS); no own
`users` table, no app encryption, no blind index; no DTO/`class-validator`
(domain rules become CHECK constraints or live in the agent); migrations move
from TypeORM `*.ts` (with `down`) to immutable Gen 3 SQL files (no `down`).

## AWS environment (new AWS experience)
Single assigned Region, managed IAM, nothing cross-Region. Amplify Gen 3 (hosting
+ data backend + its managed Postgres) are **regional** — everything lives in the
project Region; this design needs no multi-Region/replication/multi-Region KMS,
so there is no conflict. Encryption at rest is platform-provided in that Region
(the basis for Decision 5). This spec needs **no special IAM**: the Data API is
reached with `apikey` + user JWT, not IAM. **Confirm** Gen 3 data backend is
available in the project Region (open point 3).

## Out of scope (restated)
Sign-in / identity (spec 2); the agent's reasoning/tools/deployment (spec 3);
frontend wiring (spec 4); migrating v1 data; multi-currency/FX; any real-money
movement or bank connection (product non-goal).

## Status
- Requirements (business): settled (PM).
- Design: **complete (Tech Lead)**, folding the Solution Architect's proposal.
  Four infra-dependent open points are flagged above with the default taken.
- Tasks (`tasks.md`): written (Tech Lead) against this design.

Depends on: `amplify-auth-cognito` (spec 2 — provides the user identity /
`auth.uid()`). Foundation of `agent-service-strands-fargate` (spec 3) and
`frontend-v2-rewire` (spec 4).
