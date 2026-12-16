create table if not exists owner_sessions (
  id_hash text primary key,
  owner_id text not null references owners (id) on delete cascade,
  csrf_hash text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists owner_sessions_owner on owner_sessions (owner_id);

alter table bots drop constraint if exists bots_webhook_auth_mode_check;
alter table bots add constraint bots_webhook_auth_mode_check
  check (webhook_auth_mode in ('hmac', 'bearer', 'both', 'stripe'));
