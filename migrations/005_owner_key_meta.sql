-- The dashboard shows the owner key's last 4 characters and when it was issued.
-- The key itself is still stored only as a hash. Rows from before this migration show neither.
alter table owners add column if not exists owner_key_last4 text;
alter table owners add column if not exists owner_key_issued_at timestamptz;
