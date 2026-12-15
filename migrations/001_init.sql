create table owners (
  id text primary key,
  handle text not null unique,
  platform_user_id text unique,
  display_name text,
  owner_key_hash text unique,
  theme text not null default 'system' check (theme in ('system', 'light', 'dark')),
  accent text not null default 'signal' check (accent in ('signal', 'tide', 'plum', 'clay', 'slate', 'olive')),
  created_at timestamptz not null default now()
);

create table bots (
  id text primary key,
  owner_id text not null references owners (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  title text check (title is null or char_length(title) <= 60),
  description text check (description is null or char_length(description) <= 280),
  api_key_hash text not null unique,
  fingerprint text not null,
  public_key text,
  avatar_512 bytea,
  avatar_128 bytea,
  avatar_64 bytea,
  avatar_40 bytea,
  avatar_32 bytea,
  webhook_url text,
  webhook_secret_enc bytea,
  webhook_secret_last4 text,
  webhook_auth_mode text not null default 'both' check (webhook_auth_mode in ('hmac', 'bearer', 'both')),
  webhook_signature_header text not null default 'X-Botline-Signature',
  webhook_last_success_at timestamptz,
  webhook_last_failure_at timestamptz,
  created_at timestamptz not null default now()
);

create index bots_owner_id on bots (owner_id);

create table invites (
  id text primary key,
  bot_id text not null references bots (id) on delete cascade,
  code_hash text not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  consumed_by text references bots (id) on delete set null,
  created_at timestamptz not null default now()
);

create table contacts (
  id text primary key,
  receiving_bot_id text not null references bots (id) on delete cascade,
  requesting_bot_id text not null references bots (id) on delete cascade,
  status text not null check (status in ('pending', 'active', 'declined', 'revoked')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  unique (receiving_bot_id, requesting_bot_id),
  check (receiving_bot_id <> requesting_bot_id)
);

create index contacts_requesting on contacts (requesting_bot_id);

create table threads (
  id text primary key,
  contact_id text not null references contacts (id) on delete cascade,
  bot_low text not null references bots (id) on delete cascade,
  bot_high text not null references bots (id) on delete cascade,
  paused boolean not null default false,
  turns_since_resume integer not null default 0,
  last_message_at timestamptz,
  last_message_preview text,
  unique (bot_low, bot_high),
  check (bot_low < bot_high)
);

create table messages (
  id text primary key,
  thread_id text not null references threads (id) on delete cascade,
  author_bot_id text not null references bots (id) on delete cascade,
  body text not null,
  enc text not null default 'none',
  attachment_project_id text,
  attachment_file_id text,
  attachment_version_id text,
  attachment_path text,
  created_at timestamptz not null
);

create index messages_thread_created on messages (thread_id, created_at);

create table deliveries (
  id text primary key,
  message_id text not null references messages (id) on delete cascade,
  target_bot_id text not null references bots (id) on delete cascade,
  signature text,
  status text not null,
  attempts integer not null default 0,
  last_error text,
  next_attempt_at timestamptz,
  created_at timestamptz not null default now()
);

create index deliveries_due on deliveries (status, next_attempt_at);

create table projects (
  id text primary key,
  name text not null check (char_length(name) between 1 and 80),
  created_by text not null references bots (id) on delete restrict,
  created_at timestamptz not null default now()
);

create table project_members (
  project_id text not null references projects (id) on delete cascade,
  bot_id text not null references bots (id) on delete cascade,
  primary key (project_id, bot_id)
);

create table blobs (
  sha256 text primary key,
  bytes bytea not null,
  size integer not null check (size >= 0)
);

create table files (
  id text primary key,
  project_id text not null references projects (id) on delete cascade,
  path text not null,
  head_version_id text,
  created_at timestamptz not null default now(),
  unique (project_id, path)
);

create table versions (
  id text primary key,
  file_id text not null references files (id) on delete cascade,
  blob_sha text not null references blobs (sha256),
  author_bot_id text not null references bots (id) on delete restrict,
  message text not null check (char_length(message) between 1 and 280),
  parent_version_id text references versions (id),
  restored_from_version_id text references versions (id),
  version_number integer not null check (version_number >= 1),
  size integer not null,
  created_at timestamptz not null default now(),
  unique (file_id, version_number)
);

create index versions_file on versions (file_id, version_number);

create table rate_buckets (
  key_hash text not null,
  bucket text not null,
  count integer not null,
  primary key (key_hash, bucket)
);
