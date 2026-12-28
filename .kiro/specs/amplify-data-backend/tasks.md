# Tasks — Amplify Data Backend (business data in v2)

Implementation plan. **spec 1 (the foundation)** of the v2 migration. AWS
Amplify Gen 3 managed Postgres: three tables (`transactions`, `conversations`,
`messages`) exposed over the PostgREST-compatible Data API, with per-user
isolation enforced by **RLS** so the frontend (spec 4) and the Fargate agent
(spec 3) consume the same API **on the user's behalf** (Cognito JWT), never with
a role that bypasses isolation. No v1 data migrated.

Authored by the Tech Lead against `design.md` (which folds the Solution
Architect's proposal). Schema + grants + RLS policies ship in the **same**
migration file per table (hard Gen 3 rule). Isolation is proven **through the
Data API with two real users** — direct SQL bypasses RLS.

Depends on: `amplify-auth-cognito` (spec 2 — provides the user identity /
`auth.uid()`).

- [ ] 1. Confirm the four infra-dependent open points (design "Open points")
  - Activate the **`aws-amplify`** skill and confirm, recording the outcome in
    `design.md`:
    1. the Gen 3 migration file convention
       (`migrations/<14-digit-timestamp>_<desc>.sql` via `local migration
       create`);
    2. whether `owner_id` can `references auth."user"(id) on delete cascade`
       (else `owner_id text NOT NULL DEFAULT auth.uid()` with no FK);
    3. that Amplify Gen 3 **data backend is available in the project's Region**
       (new-AWS-experience single Region) — a miss here blocks specs 2–4;
    4. the `updated_at` approach (default: a `before update` trigger).
  - Confirm `AMPLIFY_BACKEND_URL` + the **publishable** key are injected per
    deployment (never hard-code / construct them).
  - _Requirements: 7.1 · Design: "Open points", Decision 4, AWS environment_

- [ ] 2. Create the transaction enums + `transactions` table migration
  - New Gen 3 SQL migration: `CREATE TYPE transaction_type AS ENUM
    ('income','expense')` and `transaction_currency AS ENUM ('COP','USD')`
    (may live in this file or a prior `_create_transaction_enums.sql`).
  - Create `public.transactions` per the schema: `id uuid PK DEFAULT
    gen_random_uuid()`, `owner_id text NOT NULL DEFAULT auth.uid()` (FK to
    `auth."user"(id) ON DELETE CASCADE` per open point 2), `amount numeric(19,4)
    NOT NULL CHECK (amount > 0)`, `type transaction_type NOT NULL`, `currency
    transaction_currency NOT NULL`, `date date NOT NULL`, `description text`,
    `created_at`/`updated_at timestamptz NOT NULL DEFAULT now()`.
  - Indexes `idx_transactions_owner_id_date (owner_id, date DESC)` and
    `idx_transactions_owner_id_type (owner_id, type)`; `updated_at` trigger.
  - In the **same** file: `enable row level security`; **four** owner-only
    policies `TO authenticated` — `select`/`delete` with `USING ((select
    auth.uid()) = owner_id)`, `insert` with `WITH CHECK (...)`, `update` with
    both `USING` and `WITH CHECK` (prevents owner reassignment); then
    `grant select, insert, update, delete on public.transactions to
    authenticated;` (no `anon` grant).
  - _Requirements: 1.1, 2.1, 2.2, 2.3, 2.5, 2.6, 3.1, 3.3, 4.1, 5.1, 5.2, 5.3,
    5.4, 6.1 · Design: Data model, Decisions 1, 2, 6_

- [ ] 3. Create the `conversations` table migration
  - New migration: `public.conversations` — `id uuid PK`, `owner_id text NOT
    NULL DEFAULT auth.uid()` (FK as in task 2), `title text`,
    `created_at`/`updated_at timestamptz NOT NULL DEFAULT now()`; index
    `idx_conversations_owner_id_created_at (owner_id, created_at DESC)`;
    `updated_at` trigger.
  - Same file: RLS on + four owner-only policies (as task 2) + `grant select,
    insert, update, delete … to authenticated`. (PATCH/DELETE are granted for
    parity but the API contract only advertises create/read for conversations in
    v2 — Req 4.2; renaming/deleting can be surfaced later.)
  - _Requirements: 1.2, 3.1, 3.3, 4.2, 5.1, 5.3, 5.4, 6.1 · Design: Data model,
    Decisions 1, 2_

- [ ] 4. Create the `message_role` enum + `messages` table migration
  - New migration: `CREATE TYPE message_role AS ENUM ('user','agent')`; create
    `public.messages` — `id uuid PK`, `conversation_id uuid NOT NULL` FK →
    `conversations(id) ON DELETE CASCADE` (`fk_messages_conversation`), `role
    message_role NOT NULL`, `content text NOT NULL`, `created_at timestamptz NOT
    NULL DEFAULT now()` (no `owner_id`, no `updated_at` — messages are
    immutable). Index `idx_messages_conversation_id_created_at (conversation_id,
    created_at)`.
  - Same file: RLS on + **two** policies using the EXISTS predicate over
    `conversations` (`select` with `USING`, `insert` with `WITH CHECK`) so a user
    only reads/adds messages in their own conversations; `grant select, insert on
    public.messages to authenticated` only (no update/delete).
  - _Requirements: 1.3, 2.4, 3.2, 4.3, 5.1, 5.3, 6.1 · Design: Data model,
    Decision 3_

- [ ] 5. Apply locally and confirm the Data API shape
  - `local migration apply` against the local stack (Docker). Confirm each table
    is reachable at `<backend-url>/rest/<table>` and that `amount` serializes as
    a **string** and `date` as `YYYY-MM-DD`; confirm filter/order params
    (`?type=eq.`, `?date=gte./lte.`, `?conversation_id=eq.`, `?order=…`) and that
    pagination uses `limit=`+`offset=`+`order=` (≤1000 rows/read). Confirm writes
    accept `Prefer: return=representation` and that the client never needs to send
    `owner_id`.
  - _Requirements: 2.6, 4.4, 4.5 · Design: Decision 4_

- [ ] 6. Prove per-user isolation through the Data API (two real users)
  - With two disposable test users A and B (sign up, obtain each JWT), run the
    battery from the design's "Verification": positive (A creates/reads/updates/
    lists its own, `owner_id` server-assigned to A's `sub`); isolation (B gets
    A's id → `[]`; B `PATCH`/`DELETE`s A's id → `[]`/0 rows; B `POST` with
    `owner_id = A` → `409`; A `PATCH` moving its row to B → `409`; messages: B
    into A's conversation → `409`, B reads A's conversation messages → `[]`);
    no-session (`apikey` only → no access). Every call sends `apikey` +
    `Authorization: Bearer <user JWT>`; **never** `service_role`.
  - Script it (curl or a small TS client, one session per user) so it is
    repeatable against `preview`.
  - _Requirements: 3.3, 4.1, 4.2, 4.3, 5.1, 5.2, 5.3, 5.4, 6.2 · Design:
    Verification_

- [ ] 7. Lint and CI gate
  - Run `local db lint --level error` — no `rls_disabled_in_public`; run
    `--level performance` and resolve `auth_rls_initplan` (ensure every policy
    uses `(select auth.uid())`, not a bare `auth.uid()`) and any duplicate
    permissive policy. Wire `db lint --fail-on error` into CI.
  - _Requirements: 5.1, 6.1 · Design: Verification_

- [ ] 8. Deploy to a cloud environment and re-verify
  - `deploy -e <env>` to a `preview`/non-prod environment; re-run the task-6
    isolation battery and task-7 lint against it. Only promote to `production`
    after it is green. Record that there are **no down migrations** (revert =
    new forward migration) and that applied files are immutable.
  - _Requirements: 5.1, 5.3, 6.1, 7.1 · Design: Migrations & deployment,
    Verification_

## Notes
- **One migration file per table carries its DDL + indexes + RLS + policies +
  grant** (Gen 3 hard rule). Never disable RLS, use `USING (true)` on private
  data, or `SECURITY DEFINER` to "fix" access.
- **No auto-apply from code (Decision 7).** There is no `migration:generate`
  that mutates the DB. Create each migration with `local migration create` and
  write the SQL by hand (RLS/grants are not ORM-generated). An ORM may only emit
  DDL you paste into such a file — never `drizzle-kit push`/`migrate`,
  `prisma migrate dev`/`db push`, or TypeORM `synchronize`.
- **Isolation is in the database (RLS), not in app code** — that is what lets the
  external Fargate agent reuse the same API safely. All access is **on the user's
  behalf** via the forwarded JWT; `service_role` is never used for user data.
- **Non-disclosing by construction:** not-found == not-owned (`[]` on read, 0
  rows on update/delete, generic `409` on disallowed insert). The frontend maps a
  `[]` get-by-id to a generic 404.
- **No app encryption / no DTO layer in v2** — domain rules beyond the type live
  as DB constraints (`CHECK (amount > 0)`, enums, `date`); richer rules belong to
  the agent (spec 3).
- Scope guard: no sign-in (spec 2), no agent logic/deploy (spec 3), no frontend
  (spec 4), no v1 data migration, no FX, no real-money movement.

## Status
- Requirements: PM-owned (settled, business level).
- Design: complete (Tech Lead), folding the Solution Architect's proposal.
- Tasks: **written (Tech Lead) — ready to implement** once the task-1 infra
  points are confirmed. Checkboxes are marked by the Tech Lead/PM as work lands
  (engineers are read-only on `.kiro/specs/**`).

Depends on: `amplify-auth-cognito` (spec 2).
Foundation of `agent-service-strands-fargate` (spec 3) and `frontend-v2-rewire`
(spec 4).
