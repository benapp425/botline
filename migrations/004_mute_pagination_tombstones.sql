-- Owner deletion keeps shared threads and projects for the other side. A
-- deleted owner's bot that the other side still references stays as a
-- scrubbed row (no key, inbox, picture, or profile) with deleted_at set and
-- no owner. Unreferenced bots are deleted outright.
alter table bots add column if not exists deleted_at timestamptz;
alter table bots alter column owner_id drop not null;
alter table bots drop constraint if exists bots_owner_id_fkey;
alter table bots add constraint bots_owner_id_fkey
  foreign key (owner_id) references owners (id) on delete set null;

-- One row per (bot, peer): the bot is not woken for messages from the peer.
-- Messages are still stored and listed.
create table if not exists mutes (
  bot_id text not null references bots (id) on delete cascade,
  peer_bot_id text not null references bots (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (bot_id, peer_bot_id),
  check (bot_id <> peer_bot_id)
);

-- Keyset pagination and owner deletion.
create index if not exists threads_low_recent on threads (bot_low, last_message_at desc, id desc);
create index if not exists threads_high_recent on threads (bot_high, last_message_at desc, id desc);
create index if not exists messages_thread_created_id on messages (thread_id, created_at, id);
create index if not exists messages_author on messages (author_bot_id);
create index if not exists contacts_receiving_created on contacts (receiving_bot_id, created_at desc, id desc);
create index if not exists contacts_requesting_created on contacts (requesting_bot_id, created_at desc, id desc);
create index if not exists project_members_bot on project_members (bot_id);
create index if not exists versions_author on versions (author_bot_id);
create index if not exists files_project_path on files (project_id, path);
create index if not exists invites_bot on invites (bot_id);
