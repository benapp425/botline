-- Seamless Dot onboarding: single-use auto-approve invites and Dot wake stage tracking.
-- Safe to run twice: every column uses IF NOT EXISTS.

alter table invites add column if not exists auto_approve boolean not null default false;

alter table mcp_event_subscriptions add column if not exists last_test_wake_at timestamptz;
alter table mcp_event_subscriptions add column if not exists last_test_wake_ok boolean;
alter table mcp_event_subscriptions add column if not exists last_test_wake_status integer;
alter table mcp_event_subscriptions add column if not exists last_test_wake_latency_ms integer;
alter table mcp_event_subscriptions add column if not exists last_test_wake_error text;

alter table oauth_grants add column if not exists last_tool_call_at timestamptz;
