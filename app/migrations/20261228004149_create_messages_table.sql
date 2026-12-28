-- create messages table
--
-- v2 data backend (spec `amplify-data-backend`). An immutable turn within a
-- conversation, authored by the user or the agent. Messages have no user_id:
-- ownership is inherited from the conversation via RLS EXISTS, a single source
-- of truth for the owner.

create type message_role as enum ('user', 'agent');

create table public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null
                    constraint fk_messages_conversation
                    references public.conversations(id) on delete cascade,
  role            message_role not null,   -- author: user | agent
  content         text not null,
  created_at      timestamptz not null default now()   -- immutable: no updated_at
);

create index idx_messages_conversation_id_created_at on public.messages (conversation_id, created_at);

alter table public.messages enable row level security;

-- Ownership inherited from the conversation: a user only reads/adds messages in
-- their own conversations. Inserting into someone else's conversation fails the
-- WITH CHECK (Data API -> 409).
create policy "messages_select_in_own_conversation" on public.messages for select
  to authenticated using (exists (
    select 1 from public.conversations c
    where c.id = messages.conversation_id
      and c.user_id = (select auth.uid())
  ));
create policy "messages_insert_in_own_conversation" on public.messages for insert
  to authenticated with check (exists (
    select 1 from public.conversations c
    where c.id = messages.conversation_id
      and c.user_id = (select auth.uid())
  ));

-- Only select + insert: messages are immutable turns (no update/delete),
-- so even the owner cannot mutate a turn through the API.
grant select, insert on public.messages to authenticated;
