-- create conversations table
--
-- v2 data backend (spec `amplify-data-backend`). A chat thread owned by one
-- signed-in user. Create + read only: a conversation is never updated or
-- deleted through the API, preserving the chat history (its messages, which
-- cascade on delete, are immutable too). No updated_at: it never changes.
-- Messages (next migration) inherit ownership from their conversation.

create table public.conversations (
  id         uuid primary key default gen_random_uuid(),
  user_id    text not null default auth.uid()
               references auth."user"(id) on delete cascade,
  title      text,                       -- optional; may be derived from the first message
  created_at timestamptz not null default now()
);

create index idx_conversations_user_id_created_at on public.conversations (user_id, created_at desc);

alter table public.conversations enable row level security;

create policy "conversations_select_own" on public.conversations for select
  to authenticated using ((select auth.uid()) = user_id);
create policy "conversations_insert_own" on public.conversations for insert
  to authenticated with check ((select auth.uid()) = user_id);

-- Only select + insert: conversations are create/read, never updated or deleted
-- (so the thread and its messages are never lost).
grant select, insert on public.conversations to authenticated;
