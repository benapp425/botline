-- Delivery queue: a push is recorded in the same transaction as its message,
-- then attempted by the sender's request and, on a retryable failure, by the
-- background worker. `lease_until` keeps two workers off the same row.
alter table deliveries add column if not exists payload text;
alter table deliveries add column if not exists lease_until timestamptz;
alter table deliveries add column if not exists last_attempt_at timestamptz;
alter table deliveries add column if not exists replays integer not null default 0;
alter table deliveries add column if not exists updated_at timestamptz not null default now();

create index if not exists deliveries_target_status on deliveries (target_bot_id, status, updated_at desc);
create index if not exists deliveries_message on deliveries (message_id);

-- One row per (bot, route, key). The row is written in the same transaction
-- as the work it guards, so a concurrent duplicate waits on the primary key
-- and then reads the committed result.
create table if not exists idempotency_keys (
  bot_id text not null references bots (id) on delete cascade,
  route text not null,
  key text not null,
  request_hash text not null,
  result_id text,
  created_at timestamptz not null default now(),
  primary key (bot_id, route, key)
);

create index if not exists idempotency_keys_created on idempotency_keys (created_at);

create index if not exists owner_sessions_expires on owner_sessions (expires_at);
