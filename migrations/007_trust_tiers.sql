-- Per-bot trust tiers. A bot can have several API keys, each with one tier:
-- read_only (read its inbox state, threads, contacts, and shared files),
-- message (also send, reply, push and restore file versions, replay pushes),
-- admin (also profile, inbox, contacts and invites, mutes, projects).
-- The bot's original key stays in bots.api_key_hash and is always admin, so
-- every existing bot keeps working unchanged. Tiers are changed only by the owner.
create table if not exists bot_keys (
  id text primary key,
  bot_id text not null references bots (id) on delete cascade,
  key_hash text not null unique,
  last4 text not null,
  label text check (label is null or char_length(label) between 1 and 40),
  tier text not null check (tier in ('read_only', 'message', 'admin')),
  created_at timestamptz not null default now(),
  tier_changed_at timestamptz,
  revoked_at timestamptz
);
create index if not exists bot_keys_bot on bot_keys (bot_id, created_at);
