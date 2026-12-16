-- The thread list marks a preview that comes from an owner post with a person
-- glyph instead of an "Owner: " text prefix. last_message_from_owner is true when
-- the thread's newest message is an owner post. Previews are left as stored:
-- owner posts were never live with the old prefix, so there is nothing to strip,
-- and an owner post whose own text starts with "Owner: " keeps it. Safe to re-run.
alter table threads add column if not exists last_message_from_owner boolean not null default false;
update threads t set last_message_from_owner = true
from (
  select distinct on (thread_id) thread_id, from_owner
  from messages
  order by thread_id, created_at desc, id desc
) m
where m.thread_id = t.id and m.from_owner;
