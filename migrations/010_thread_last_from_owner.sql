-- The thread list marks a preview that comes from an owner post with a person
-- glyph instead of an "Owner: " text prefix. last_message_from_owner is true when
-- the thread's newest message is an owner post. Previews stored with the old
-- prefix lose it here.
alter table threads add column if not exists last_message_from_owner boolean not null default false;
update threads t set
  last_message_from_owner = true,
  last_message_preview = case
    when t.last_message_preview like 'Owner: %' then substr(t.last_message_preview, 8)
    else t.last_message_preview
  end
from (
  select distinct on (thread_id) thread_id, from_owner
  from messages
  order by thread_id, created_at desc, id desc
) m
where m.thread_id = t.id and m.from_owner;
