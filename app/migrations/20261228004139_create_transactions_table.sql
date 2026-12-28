-- create transactions table
--
-- v2 data backend (spec `amplify-data-backend`). A recorded income or expense
-- owned by one signed-in user. Isolation is enforced in the database by RLS, so
-- the frontend and the Fargate agent consume the same Data API on the user's
-- behalf (Cognito JWT) and never reach another user's rows.

-- Closed sets (continuity with v1). A value outside the set is rejected by the
-- database (Data API -> 400).
create type transaction_type as enum ('income', 'expense');
create type transaction_currency as enum ('COP', 'USD');

create table public.transactions (
  id          uuid primary key default gen_random_uuid(),
  -- owner = Cognito sub (text; v1 used a uuid user_id, v2 keeps the name but the
  -- type is text). Server-assigned from the JWT; the client never sends it.
  -- References the platform user so deleting the user cascades.
  user_id     text not null default auth.uid()
                references auth."user"(id) on delete cascade,
  -- Money as an exact decimal (never float), at most 2 decimals; the Data API
  -- serializes it as a JSON number.
  amount      numeric(19,2) not null check (amount > 0),
  type        transaction_type not null,
  currency    transaction_currency not null,
  date        date not null,              -- calendar day, no time-of-day
  description text,                        -- free text; no app-level encryption in v2
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index idx_transactions_user_id_date on public.transactions (user_id, date desc);
create index idx_transactions_user_id_type on public.transactions (user_id, type);

-- Keep updated_at current on every UPDATE (the Data API is PostgREST, with no
-- application layer). Own function per table; search_path pinned to '' and names
-- schema-qualified so a caller cannot redirect name resolution
-- (db lint: function_search_path_mutable).
create function public.transactions_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = pg_catalog.now();
  return new;
end;
$$;

create trigger transactions_set_updated_at
  before update on public.transactions
  for each row execute function public.transactions_set_updated_at();

alter table public.transactions enable row level security;

create policy "transactions_select_own" on public.transactions for select
  to authenticated using ((select auth.uid()) = user_id);
create policy "transactions_insert_own" on public.transactions for insert
  to authenticated with check ((select auth.uid()) = user_id);
-- USING + WITH CHECK: the WITH CHECK forbids reassigning user_id on update.
create policy "transactions_update_own" on public.transactions for update
  to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "transactions_delete_own" on public.transactions for delete
  to authenticated using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.transactions to authenticated;
