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

> **Implemented & verified.** Deltas from the original plan, decided during
> implementation (see "Implementation deltas" below): owner column named
> **`user_id`** (text, not `owner_id`); `amount` is **`numeric(19,2)`** and the
> Data API serializes it as a **JSON number** (not a string); **`conversations`
> and `messages` are immutable** (grant `select, insert` only — no update/delete);
> **`updated_at` only on `transactions`**, maintained by a **per-table** trigger
> function (not a shared one). Applied and verified against the **cloud `preview`
> / `develop` branch** (Docker-free path), Region `us-east-2`.

Depends on: `amplify-auth-cognito` (spec 2 — provides the user identity /
`auth.uid()`).

- [x] 1. Confirm the four infra-dependent open points (design "Open points")
  - Confirmed against the live app: (1) Gen 3 migration convention
    `migrations/<14-digit-timestamp>_<desc>.sql` via `local migration create`;
    (2) `user_id text ... references auth."user"(id) on delete cascade` works
    (FK kept); (3) Amplify Gen 3 data backend is available in the project Region
    **us-east-2** (plan FREE); (4) `updated_at` kept current by a trigger.
  - `AMPLIFY_BACKEND_URL` + publishable key are injected per deployment (read via
    `backend info`; never hard-coded).
  - _Requirements: 7.1 · Design: "Open points", Decision 4, AWS environment_

- [x] 2. Create the transaction enums + `transactions` table migration
  - `20261228004139_create_transactions_table.sql`: enums `transaction_type`
    (`income`|`expense`) + `transaction_currency` (`COP`|`USD`); table with
    `id uuid PK`, **`user_id text NOT NULL DEFAULT auth.uid()`** FK →
    `auth."user"(id) ON DELETE CASCADE`, **`amount numeric(19,2) NOT NULL CHECK
    (amount > 0)`**, `type`, `currency`, `date`, `description`, `created_at`,
    **`updated_at`**; indexes `idx_transactions_user_id_date (user_id, date DESC)`
    and `idx_transactions_user_id_type (user_id, type)`; a **per-table** trigger
    function `transactions_set_updated_at()` (`set search_path = ''`, uses
    `pg_catalog.now()`) + its `before update` trigger.
  - Same file: RLS on + **four** owner-only policies `TO authenticated`
    (`(select auth.uid()) = user_id`; update has `USING` + `WITH CHECK` to block
    owner reassignment); `grant select, insert, update, delete ... to
    authenticated` (no `anon`). Full CRUD (transactions are editable).
  - _Requirements: 1.1, 2.1, 2.2, 2.3, 2.5, 2.6, 3.1, 3.3, 4.1, 5.1, 5.2, 5.3,
    5.4, 6.1 · Design: Data model, Decisions 1, 2, 6_

- [x] 3. Create the `conversations` table migration
  - `20261228004147_create_conversations_table.sql`: `id uuid PK`,
    **`user_id text NOT NULL DEFAULT auth.uid()`** FK (cascade), `title text`,
    `created_at` (**no `updated_at`**); index
    `idx_conversations_user_id_created_at (user_id, created_at DESC)`.
  - Same file: RLS on + **two** owner-only policies (`select`, `insert`);
    **`grant select, insert ... to authenticated` only** — a conversation is
    **create/read, never updated or deleted** (preserves the thread and its
    messages). Decision changed from the original "full CRUD for parity".
  - _Requirements: 1.2, 3.1, 3.3, 4.2, 5.1, 5.3, 5.4, 6.1 · Design: Data model,
    Decisions 1, 2_

- [x] 4. Create the `message_role` enum + `messages` table migration
  - `20261228004149_create_messages_table.sql`: enum `message_role`
    (`user`|`agent`); table `id uuid PK`, `conversation_id uuid NOT NULL` FK →
    `conversations(id) ON DELETE CASCADE` (`fk_messages_conversation`), `role`,
    `content text NOT NULL`, `created_at` (no `user_id`, no `updated_at` —
    immutable). Index `idx_messages_conversation_id_created_at`.
  - Same file: RLS on + **two** policies using the EXISTS predicate over
    `conversations` (ownership inherited; `select` + `insert`); **`grant select,
    insert ... to authenticated` only** (no update/delete — immutable turns).
  - _Requirements: 1.3, 2.4, 3.2, 4.3, 5.1, 5.3, 6.1 · Design: Data model,
    Decision 3_

- [x] 5. Apply and confirm the Data API shape
  - Applied to the cloud **`preview`/`develop`** branch (Docker-free path:
    `deploy --branch-arn <develop>`; the local Docker stack was not used).
    Confirmed each table reachable at `<backend-url>/rest/<table>`; **`amount`
    serializes as a JSON number** with 2 decimals (e.g. `19154667.5`) — not a
    string, per the decision to keep it a number — and `date` as `YYYY-MM-DD`;
    writes accept `Prefer: return=representation`; the client never sends
    `user_id` (server-assigned from the JWT via `DEFAULT auth.uid()`).
  - _Requirements: 2.6, 4.4, 4.5 · Design: Decision 4_

- [x] 6. Prove per-user isolation through the Data API (two real users)
  - Ran the full battery against the Data API with two disposable users A/B
    (email/password temporarily enabled on `preview`, then reverted to
    Google-only): positive (A creates/reads/updates/lists its own; `user_id`
    server-assigned to A's `sub`; `amount` a number); isolation (B → A's id `[]`;
    B `PATCH`/`DELETE` A's id `[]`/0 rows; B `POST` with `user_id = A` → `409`;
    A `PATCH` moving its row to B → `409`); conversations immutable (owner
    `PATCH`/`DELETE` → `403` no grant); messages (B into A's conversation →
    `409`, B reads A's messages → `[]`); no-session (`apikey` only → `401`).
    Never used `service_role`. Test data and users cleaned up afterward.
  - _Requirements: 3.3, 4.1, 4.2, 4.3, 5.1, 5.2, 5.3, 5.4, 6.2 · Design:
    Verification_

- [x] 7. Lint and CI gate
  - `db lint --level error` → **0 findings** (no `rls_disabled_in_public`);
    `--level performance` → **0 findings** (all policies use
    `(select auth.uid())`; the `function_search_path_mutable` warning was
    resolved by pinning `set search_path = ''` on the trigger functions).
    `db lint --fail-on error` is the intended CI gate.
  - _Requirements: 5.1, 6.1 · Design: Verification_

- [x] 8. Deploy to a cloud environment and re-verify
  - Deployed to **`preview`** (git-push on `develop`, then
    `deploy --branch-arn <develop>` to apply migrations); re-ran the task-6
    isolation battery and task-7 lint against it — green. **`production` not
    touched** (code only flows to `develop`/`preview`). No down migrations
    (revert = new forward migration); applied files are immutable. The **site
    build** (`next build`) still fails ("Couldn't find any pages or app
    directory") — that is **spec 4 (`frontend-v2-rewire`)**, not this spec; the
    data backend (migrations + Data API) applies and works regardless.
  - _Requirements: 5.1, 5.3, 6.1, 7.1 · Design: Migrations & deployment,
    Verification_

## Implementation deltas (decided during implementation)
These supersede the as-written design/tasks where they differ; the design's
intent (exact money, closed sets, per-user non-disclosing isolation) is
preserved.
1. **Owner column `user_id` (text), not `owner_id`** — keeps the v1 name; type
   is `text` (Cognito `sub`), server-assigned via `DEFAULT auth.uid()`.
2. **`amount numeric(19,2)`, serialized as a JSON number** — money is an exact
   numeric with at most 2 decimals; the API returns it as a number (not a
   string). Supersedes the design's `numeric(19,4)` + "string" note.
3. **`conversations` and `messages` are immutable** — grant `select, insert`
   only (no update/delete). A conversation is create/read; a message is a
   read/create immutable turn. Supersedes the design's "full CRUD for
   conversations". `transactions` keeps full CRUD.
4. **`updated_at` only on `transactions`** (conversations/messages have none),
   maintained by a **per-table** trigger function (`transactions_set_updated_at`)
   rather than a shared `public.set_updated_at`.
5. **Docker-free path** — applied/verified against the cloud `preview`/`develop`
   branch instead of the local Docker stack (`local migration apply`), since
   Docker was not used in this environment.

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
- Tasks: **all 8 complete — implemented and verified** against the cloud
  `preview`/`develop` branch (us-east-2): 3 migrations applied, `amount
  numeric(19,2)`, per-user RLS isolation proven via the Data API with two users,
  `db lint` clean. See "Implementation deltas" for where the result differs from
  the as-written plan. The site build is deferred to spec 4.

Depends on: `amplify-auth-cognito` (spec 2).
Foundation of `agent-service-strands-fargate` (spec 3) and `frontend-v2-rewire`
(spec 4).
