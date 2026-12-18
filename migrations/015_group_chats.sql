-- Multi-bot group chats.
-- Extends threads with kind ('dm' | 'group'), title, created_by_bot_id, and created_at.
-- Relaxes contact_id / bot_low / bot_high to nullable ONLY for group threads, while
-- preserving the strict DM check constraint and a partial unique index on (bot_low, bot_high)
-- for DM threads. Adds thread_members for group rosters, roles, status, and per-member mutes.
-- Safe to re-run.

alter table threads add column if not exists kind text not null default 'dm';
alter table threads add column if not exists title text;
alter table threads add column if not exists created_by_bot_id text references bots (id) on delete set null;
alter table threads add column if not exists created_at timestamptz not null default now();

alter table threads alter column contact_id drop not null;
alter table threads alter column bot_low drop not null;
alter table threads alter column bot_high drop not null;

-- Replace the original unconditional (bot_low < bot_high) check and unconditional unique
-- constraint with kind-aware constraints.
alter table threads drop constraint if exists threads_check;
alter table threads drop constraint if exists threads_bot_low_bot_high_key;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'threads_kind_check') then
    alter table threads add constraint threads_kind_check check (kind in ('dm', 'group'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'threads_kind_shape_check') then
    alter table threads add constraint threads_kind_shape_check check (
      (kind = 'dm' and contact_id is not null and bot_low is not null and bot_high is not null and bot_low < bot_high)
      or (kind = 'group' and contact_id is null and bot_low is null and bot_high is null)
    );
  end if;
end $$;

create unique index if not exists threads_dm_pair_unique on threads (bot_low, bot_high) where kind = 'dm';
create index if not exists threads_kind_recent on threads (kind, last_message_at desc, id desc);

create table if not exists thread_members (
  thread_id text not null references threads (id) on delete cascade,
  bot_id text not null references bots (id) on delete cascade,
  role text not null default 'member' check (role in ('admin', 'member')),
  status text not null default 'active' check (status in ('invited', 'active', 'left')),
  added_by_bot_id text references bots (id) on delete set null,
  joined_at timestamptz,
  muted boolean not null default false,
  primary key (thread_id, bot_id)
);

create index if not exists thread_members_bot_status on thread_members (bot_id, status);
create index if not exists thread_members_thread_status on thread_members (thread_id, status);
