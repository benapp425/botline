-- Owner posts into threads. A message written by the owner from the dashboard is
-- stored as a message from the owner's bot (author_bot_id) with from_owner set,
-- so existing readers still see which side it came from. It is labelled as from
-- the owner everywhere it is shown or pushed.
-- An owner post is also delivered to the owner's own bot, so it sees what its owner said.
alter table messages add column if not exists from_owner boolean not null default false;
