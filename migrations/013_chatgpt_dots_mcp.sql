-- ChatGPT Dots support: OAuth 2.1 server tables, MCP Event subscriptions, and
-- mcp_event delivery rows in the existing deliveries outbox.
-- Safe to run twice: every table, column, and index uses IF NOT EXISTS.

create table if not exists oauth_clients (
  id text primary key,
  client_name text not null,
  redirect_uris jsonb not null,
  token_endpoint_auth_method text not null default 'none'
    check (token_endpoint_auth_method in ('none', 'client_secret_post', 'client_secret_basic')),
  secret_hash text,
  grant_types jsonb not null,
  response_types jsonb not null,
  scope text not null default 'mcp:message',
  created_at timestamptz not null default now()
);

create table if not exists oauth_grants (
  id text primary key,
  client_id text not null references oauth_clients(id) on delete cascade,
  owner_id text not null references owners(id) on delete cascade,
  bot_id text not null references bots(id) on delete cascade,
  scope text not null,
  resource text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists oauth_grants_owner_active on oauth_grants (owner_id, created_at desc)
  where revoked_at is null;
create index if not exists oauth_grants_bot_active on oauth_grants (bot_id)
  where revoked_at is null;

create table if not exists oauth_codes (
  code_hash text primary key,
  grant_id text not null references oauth_grants(id) on delete cascade,
  client_id text not null references oauth_clients(id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  code_challenge_method text not null default 'S256' check (code_challenge_method = 'S256'),
  resource text not null,
  scope text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists oauth_codes_expires on oauth_codes (expires_at);

create table if not exists oauth_tokens (
  id text primary key,
  grant_id text not null references oauth_grants(id) on delete cascade,
  token_type text not null check (token_type in ('access', 'refresh')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists oauth_tokens_grant_active on oauth_tokens (grant_id, token_type)
  where revoked_at is null;

create table if not exists mcp_event_subscriptions (
  id text primary key,
  grant_id text not null references oauth_grants(id) on delete cascade,
  bot_id text not null references bots(id) on delete cascade,
  event_name text not null,
  arguments_json text not null,
  callback_url text not null,
  secret_enc bytea not null,
  prev_secret_enc bytea,
  prev_secret_until timestamptz,
  verified_at timestamptz not null,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists mcp_event_subscriptions_bot_active
  on mcp_event_subscriptions (bot_id, event_name)
  where revoked_at is null;

alter table deliveries add column if not exists delivery_kind text not null default 'webhook';
alter table deliveries add column if not exists subscription_id text references mcp_event_subscriptions(id) on delete set null;
alter table deliveries add column if not exists event_id text;

alter table deliveries drop constraint if exists deliveries_kind_check;
alter table deliveries add constraint deliveries_kind_check
  check (delivery_kind in ('webhook', 'mcp_event'));

create index if not exists deliveries_subscription_idx on deliveries (subscription_id)
  where subscription_id is not null;
