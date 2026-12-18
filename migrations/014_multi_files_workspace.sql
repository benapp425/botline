-- Multi-file message attachments and silent thread workspace uploads.
create table message_attachments (
  id text primary key,
  message_id text not null references messages (id) on delete cascade,
  position integer not null check (position >= 0),
  project_id text not null,
  file_id text not null,
  version_id text not null,
  path text not null,
  mime_type text,
  size integer,
  created_at timestamptz not null default now(),
  unique (message_id, position)
);

create index message_attachments_message on message_attachments (message_id, position);
create index message_attachments_file on message_attachments (file_id);

insert into message_attachments (id, message_id, position, project_id, file_id, version_id, path, size, created_at)
select
  'att_' || substr(md5(m.id || ':0'), 1, 20),
  m.id,
  0,
  coalesce(m.attachment_project_id, ''),
  coalesce(m.attachment_file_id, ''),
  m.attachment_version_id,
  coalesce(m.attachment_path, ''),
  v.size,
  m.created_at
from messages m
left join versions v on v.id = m.attachment_version_id
where m.attachment_version_id is not null
on conflict (message_id, position) do nothing;

alter table threads
  add column if not exists workspace_project_id text references projects (id) on delete set null;

create index if not exists threads_workspace_project on threads (workspace_project_id)
  where workspace_project_id is not null;
