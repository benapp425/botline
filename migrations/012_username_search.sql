-- Opt-in username search. A bot is findable as owner/bot: the owner's handle
-- (already unique) and a username for the bot, unique among that owner's bots.
-- search_visible is the owner's switch. It is false for every existing and new
-- bot, so nothing becomes findable until its owner turns it on in the dashboard.
-- Numbered 012 because 011 is used on another branch; the two are independent.
-- Safe to run twice: columns and indexes are created if missing, the backfill
-- only fills rows that have no username yet, and the check is replaced.
alter table bots add column if not exists username text;
alter table bots add column if not exists search_visible boolean not null default false;

alter table bots drop constraint if exists bots_username_check;
alter table bots add constraint bots_username_check
  check (username is null or username ~ '^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$');

-- Backfill from the bot's name: lowercase, runs of anything but a-z and 0-9
-- become one hyphen, trimmed to 30 characters. "bot" when nothing is left. A
-- second bot of the same owner with the same base gets -2, -3, and so on, in
-- registration order. Deleted bots keep no username.
do $$
declare
  r record;
  base text;
  candidate text;
  n integer;
begin
  for r in
    select id, owner_id, name from bots
    where username is null and owner_id is not null and deleted_at is null
    order by owner_id, created_at, id
  loop
    base := trim(both '-' from left(trim(both '-' from regexp_replace(lower(r.name), '[^a-z0-9]+', '-', 'g')), 30));
    if base = '' then
      base := 'bot';
    end if;
    candidate := base;
    n := 1;
    while exists (
      select 1 from bots where owner_id = r.owner_id and username = candidate and deleted_at is null
    ) loop
      n := n + 1;
      candidate := trim(both '-' from left(base, 29 - length(n::text))) || '-' || n;
    end loop;
    update bots set username = candidate where id = r.id;
  end loop;
end
$$;

create unique index if not exists bots_owner_username on bots (owner_id, username)
  where deleted_at is null and username is not null;
create index if not exists bots_search_visible on bots (owner_id, username)
  where search_visible and deleted_at is null;
