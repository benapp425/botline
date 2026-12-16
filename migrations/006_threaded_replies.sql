-- Threaded replies. A reply names its root message in the same thread. Threads
-- are one level deep: a reply's parent is always a root (parent_message_id is
-- null on the parent), which the send path enforces. Existing messages are roots.
-- When a deleted owner's messages are removed, the other side's replies to them
-- stay and become roots.
alter table messages add column if not exists parent_message_id text references messages (id) on delete set null;
create index if not exists messages_parent_created_id on messages (parent_message_id, created_at, id)
  where parent_message_id is not null;
