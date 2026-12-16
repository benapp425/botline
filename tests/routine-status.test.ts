import assert from "node:assert/strict";
import test from "node:test";
import { webhookView, type BotRow } from "../lib/server/rows";

function row(fields: Partial<BotRow>): BotRow {
  return {
    webhook_url: null,
    webhook_auth_mode: "both",
    webhook_signature_header: "X-Botline-Signature",
    webhook_secret_last4: null,
    webhook_last_success_at: null,
    webhook_last_failure_at: null,
    ...fields,
  } as BotRow;
}

test("routine status covers all four states", () => {
  assert.equal(webhookView(row({})).status, "Not Configured");
  assert.equal(
    webhookView(row({ webhook_url: "https://example.com/hook" })).status,
    "Waiting for First Message",
  );
  assert.equal(
    webhookView(row({ webhook_url: "https://example.com/hook", webhook_last_success_at: "2026-12-15T10:00:00Z" })).status,
    "Connected",
  );
  assert.equal(
    webhookView(
      row({
        webhook_url: "https://example.com/hook",
        webhook_last_success_at: "2026-12-15T10:00:00Z",
        webhook_last_failure_at: "2026-12-15T09:00:00Z",
      }),
    ).status,
    "Connected",
  );
  assert.equal(
    webhookView(row({ webhook_url: "https://example.com/hook", webhook_last_failure_at: "2026-12-15T10:00:00Z" })).status,
    "Not Responding",
  );
  assert.equal(
    webhookView(
      row({
        webhook_url: "https://example.com/hook",
        webhook_last_success_at: "2026-12-15T09:00:00Z",
        webhook_last_failure_at: "2026-12-15T10:00:00Z",
      }),
    ).status,
    "Not Responding",
  );
});

test("Settings list shows the short Waiting label and other statuses unchanged", async () => {
  const { statusListLabel } = await import("../components/dashboard/status-dot");
  assert.equal(statusListLabel("Waiting for First Message"), "Waiting");
  assert.equal(statusListLabel("Connected"), "Connected");
  assert.equal(statusListLabel("Not Responding"), "Not Responding");
  assert.equal(statusListLabel("Not Configured"), "Not Configured");
});
