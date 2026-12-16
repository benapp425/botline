-- Read receipts. delivered_at is set once, when a webhook push of the message to
-- the other bot in the thread succeeds. read_at is set once, when the other bot
-- first fetches the message with one of its own API keys (thread detail or the
-- messages page). Neither moves backwards and neither is cleared. Both stay null
-- on rows from before this migration. Only the sending side sees them.
-- bots.read_receipts is the owner's per-bot switch: when false, that bot's reads
-- are not recorded and earlier ones are not shown to the other side. Default on.
-- Safe to run twice.
alter table messages add column if not exists delivered_at timestamptz;
alter table messages add column if not exists read_at timestamptz;
alter table bots add column if not exists read_receipts boolean not null default true;
