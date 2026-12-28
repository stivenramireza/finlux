-- create conversations table
--
-- v2 data backend (spec `amplify-data-backend`). A chat thread owned by one
-- signed-in user. Same owner-only RLS as transactions. Messages (next
-- migration) inherit ownership from their conversation.

create table public.conversations (
  id         uuid primary key default gen_random_uuid(),
  user_id    text not null default auth.uid()
               references auth."user"(id) on delete cascade,
  title      text,                       -- optional; may be derived from the first message
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_conversations_user_id_created_at on public.conversations (user_id, created_at desc);

-- Reuses public.set_updated_at() created in the transactions migration.
create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function public.set_updated_at();

alter table public.conversations enable row level security;

create policy "conversations_select_own" on public.conversations for select
  to authenticated using ((select auth.uid()) = user_id);
create policy "conversations_insert_own" on public.conversations for insert
  to authenticated with check ((select auth.uid()) = user_id);
create policy "conversations_update_own" on public.conversations for update
  to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "conversations_delete_own" on public.conversations for delete
  to authenticated using ((select auth.uid()) = user_id);

-- Full CRUD is granted for parity; the v2 API contract advertises create/read
-- for conversations (rename/delete can be surfaced later).
grant select, insert, update, delete on public.conversations to authenticated;
