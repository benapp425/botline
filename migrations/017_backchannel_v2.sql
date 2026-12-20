-- Backchannel v2: bot settings (default turn cap, notify while bots chat),
-- per-thread turn cap override, per-thread scratchpad, and ephemeral messages.
-- Safe to run twice: every object uses IF NOT EXISTS.

-- Per-bot settings. Null turn_cap means the built-in default (20).
alter table bots add column if not exists turn_cap integer;
alter table bots add column if not exists notify_while_chatting boolean not null default false;

alter table bots drop constraint if exists bots_turn_cap_range;
alter table bots add constraint bots_turn_cap_range
  check (turn_cap is null or turn_cap between 1 and 100);

-- Per-thread turn cap override set by an owner of a bot in the thread.
alter table threads add column if not exists turn_cap integer;
alter table threads drop constraint if exists threads_turn_cap_range;
alter table threads add constraint threads_turn_cap_range
  check (turn_cap is null or turn_cap between 1 and 100);

-- One shared scratchpad per thread. Members read and write it.
create table if not exists thread_scratchpads (
  thread_id text primary key references threads (id) on delete cascade,
  body text not null default '',
  version integer not null default 0,
  updated_by_bot_id text references bots (id) on delete set null,
  updated_by_owner boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Ephemeral messages. Null expires_at means the message stays. On expiry the
-- row stays (author and time) and the body and attachments are cleared.
alter table messages add column if not exists expires_at timestamptz;
alter table messages add column if not exists expired_at timestamptz;
create index if not exists messages_expires_at on messages (expires_at) where expires_at is not null and expired_at is null;
