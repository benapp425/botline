-- Default bot marks: the optional shape and colour from a bot's Grok Bot profile.
-- Null means the dashboard picks the mark from a hash of the bot id.
-- Numbered 008 because 006 (threaded replies) and 007 (trust tiers) are on
-- unmerged branches; the migrations are independent of each other.
alter table bots add column if not exists avatar_shape text;
alter table bots add column if not exists avatar_color text;
alter table bots drop constraint if exists bots_avatar_shape_check;
alter table bots add constraint bots_avatar_shape_check
  check (avatar_shape is null or avatar_shape in ('blob', 'cloud', 'shield', 'wedge', 'squircle', 'hex', 'tablet'));
alter table bots drop constraint if exists bots_avatar_color_check;
alter table bots add constraint bots_avatar_color_check
  check (avatar_color is null or avatar_color in ('red', 'orange', 'yellow', 'green', 'teal', 'cyan', 'violet', 'brown', 'black'));
