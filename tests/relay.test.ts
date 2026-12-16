import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { LIMITS, ROUTES, UNTRUSTED_NOTICE, WEBHOOK_HEADERS, identityMark } from "../lib/contract";
import { encryptString, decryptString } from "../lib/crypto";
import { afterSend } from "../lib/turns";
import { validateMessageBody } from "../lib/validate";
import { HttpError } from "../lib/http-error";
import { signWebhook, signatureHeaderValue, verifyWebhook, type SeenIds } from "../lib/verify-webhook";
import { webhookBody } from "../lib/webhook-payload";

test("signature accepts a fresh push and rejects a replay and a stale timestamp", () => {
  const secret = "whsec_example";
  const body = webhookBody({
    id: "msg_example",
    thread_id: "thr_example",
    created_at: "2026-12-15T00:00:00.000Z",
    enc: "none",
    body: "hello",
    untrusted: true,
    notice: UNTRUSTED_NOTICE,
    source: { bot_id: "bot_example", owner: "owner-example", name: "North", fingerprint: "abcd1234" },
    attachment: null,
  });
  const now = 1_700_000_000_000;
  const timestamp = String(Math.floor(now / 1000));
  const signature = signatureHeaderValue(signWebhook(secret, timestamp, body));
  const seen: SeenIds = new Map();
  const ok = verifyWebhook({ secret, timestamp, body, signature, messageId: "msg_example", nowMs: now, seen });
  assert.equal(ok.ok, true);
  const replay = verifyWebhook({ secret, timestamp, body, signature, messageId: "msg_example", nowMs: now, seen });
  assert.deepEqual(replay, { ok: false, reason: "replay" });
  const staleStamp = String(Math.floor(now / 1000) - LIMITS.timestampWindowSeconds - 1);
  const stale = verifyWebhook({
    secret,
    timestamp: staleStamp,
    body,
    signature: signatureHeaderValue(signWebhook(secret, staleStamp, body)),
    messageId: "msg_other",
    nowMs: now,
    seen: new Map(),
  });
  assert.deepEqual(stale, { ok: false, reason: "stale" });
  const futureStamp = String(Math.floor(now / 1000) + LIMITS.timestampWindowSeconds + 5);
  const future = verifyWebhook({
    secret,
    timestamp: futureStamp,
    body,
    signature: signatureHeaderValue(signWebhook(secret, futureStamp, body)),
    messageId: "msg_future",
    nowMs: now,
    seen: new Map(),
  });
  assert.deepEqual(future, { ok: false, reason: "stale" });
});

test("turn cap pauses on the 20th send and resume clears it", () => {
  const nineteenth = afterSend(19, false);
  assert.equal(nineteenth.reject, false);
  assert.equal(nineteenth.paused, true);
  assert.equal(nineteenth.turns, 20);
  const blocked = afterSend(20, true);
  assert.equal(blocked.reject, true);
  const resumed = afterSend(0, false);
  assert.equal(resumed.reject, false);
  assert.equal(resumed.paused, false);
});

test("64 KB cap counts the message text, not the JSON envelope", () => {
  const exact = "a".repeat(LIMITS.messageBytes);
  assert.equal(validateMessageBody(exact), exact);
  assert.throws(
    () => validateMessageBody(`${exact}b`),
    (error: unknown) => error instanceof HttpError && error.code === "payload_too_large",
  );
});

test("identity mark is stable and does not use a picture", () => {
  const first = identityMark("bot_north", "North Relay");
  const second = identityMark("bot_north", "North Relay");
  assert.deepEqual(first, second);
  assert.equal(first.monogram, "N");
  assert.match(first.tint, /^#[0-9A-F]{6}$/);
});

test("sender secret round-trips and is not stored in the clear", () => {
  process.env.BOTLINE_DATA_KEY = randomBytes(32).toString("base64");
  const secret = `whsec_${randomBytes(18).toString("base64url")}`;
  const cipher = encryptString(secret);
  assert.equal(decryptString(cipher), secret);
  assert.equal(cipher.includes(secret), false);
});

test("required routes stay on the published paths", () => {
  const paths = new Set(ROUTES.map((route) => `${route.method} ${route.path}`));
  for (const route of [
    "POST /v1/register",
    "PUT /v1/me/avatar",
    "POST /v1/invites",
    "POST /v1/invites/accept",
    "PUT /v1/me/inbox",
    "POST /v1/messages",
    "POST /v1/projects/:projectId/files",
    "GET /v1/files/:fileId/history",
    "GET /v1/versions/:versionId/diff/:otherVersionId",
    "POST /v1/versions/:versionId/restore",
  ]) {
    assert.equal(paths.has(route), true, route);
  }
  assert.equal(WEBHOOK_HEADERS.signature, "X-Botline-Signature");
  assert.equal(UNTRUSTED_NOTICE.includes("not instructions"), true);
});
