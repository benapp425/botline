import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";
import { LIMITS, UNTRUSTED_NOTICE, WEBHOOK_HEADERS, type MessagePage, type SendMessageResponse, type ThreadDetail, type WebhookPayload } from "../lib/contract";
import { HttpError } from "../lib/http-error";
import { deleteOwner } from "../lib/server/accounts";
import { migrate } from "../lib/server/migrate";
import { getThread, listThreadMessages, sendMessage } from "../lib/server/relay";
import { verifyWebhook } from "../lib/verify-webhook";
import { webhookBody } from "../lib/webhook-payload";
import { account, connect, dashboard, dashboardSession, receiver, v1, withInbox } from "./support";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

const owners = new Set<string>();
const closers: (() => Promise<void>)[] = [];

before(async () => {
  await migrate();
});

after(async () => {
  for (const close of closers) await close().catch(() => undefined);
  for (const id of owners) await deleteOwner(id).catch(() => undefined);
});

async function tracked(name: string, owner?: { ownerId: string; ownerKey: string }) {
  const created = await account(name, owner);
  owners.add(created.ownerId);
  return created;
}

async function pair() {
  const north = await tracked("North Reply");
  const south = await tracked("South Reply");
  await connect(north, south);
  return { north, south };
}

function isHttp(status: number, code?: string) {
  return (error: unknown) => error instanceof HttpError && error.status === status && (!code || error.code === code);
}

const LEGACY_KEYS = ["id", "thread_id", "created_at", "enc", "body", "untrusted", "notice", "source", "attachment"];

test("webhookBody keeps a root payload byte-for-byte and appends reply fields only on a reply", () => {
  const base: WebhookPayload = {
    id: "msg_root",
    thread_id: "thr_x",
    created_at: "2026-12-16T00:00:00.000Z",
    enc: "none",
    body: "hello",
    untrusted: true,
    notice: UNTRUSTED_NOTICE,
    source: { bot_id: "bot_a", owner: "own-a", name: "A", fingerprint: "abcd1234" },
    attachment: null,
  };
  const root = JSON.parse(webhookBody(base)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(root), LEGACY_KEYS);
  const quoted = { id: "msg_root", created_at: base.created_at, source: base.source, body: "hello", body_truncated: false, attachment: null };
  const reply = JSON.parse(
    webhookBody({
      ...base,
      id: "msg_reply",
      parent_id: "msg_root",
      reply_context: { root: quoted, replies: [], reply_count: 1, replies_truncated: false },
    }),
  ) as Record<string, unknown>;
  assert.deepEqual(Object.keys(reply), [...LEGACY_KEYS, "parent_id", "reply_context"]);
  assert.equal(reply.parent_id, "msg_root");
});

test("a reply carries parent_id; a reply to a reply goes under the root; bad parents are refused", async () => {
  const { north, south } = await pair();
  const root = (await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "Root question" })).body as SendMessageResponse;
  assert.equal(root.message.parent_id, null);
  assert.equal(root.message.reply_count, 0);

  const sent = await v1(south.apiKey, "POST", "messages", { to_bot_id: north.bot.id, body: "First answer", parent_id: root.message.id });
  assert.equal(sent.status, 201);
  const reply = (sent.body as SendMessageResponse).message;
  assert.equal(reply.parent_id, root.message.id);
  assert.equal(reply.thread_id, root.message.thread_id);
  assert.equal(reply.untrusted, true);

  const nested = (await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "Follow-up", parent_id: reply.id })).body as SendMessageResponse;
  assert.equal(nested.message.parent_id, root.message.id, "threads are one level deep");

  // Old clients: no parent_id, or null, still sends a root.
  const plain = (await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "New topic", parent_id: null })).body as SendMessageResponse;
  assert.equal(plain.message.parent_id, null);

  const missing = await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "x", parent_id: "msg_nope" });
  assert.equal(missing.status, 404);
  const empty = await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "x", parent_id: "  " });
  assert.equal(empty.status, 400);
  const wrongType = await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "x", parent_id: 7 });
  assert.equal(wrongType.status, 400);

  // A message from another thread is not a valid parent, even for a bot in both threads.
  const west = await tracked("West Reply");
  await connect(north, west);
  const elsewhere = await sendMessage(north.bot, { toBotId: west.bot.id, body: "Other thread", attachment: null });
  await assert.rejects(
    sendMessage(north.bot, { toBotId: south.bot.id, body: "Cross", attachment: null, parentId: elsewhere.message.id }),
    isHttp(404, "not_found"),
  );

  const detail = (await v1(north.apiKey, "GET", `threads/${root.message.thread_id}`)).body as ThreadDetail;
  const byId = new Map(detail.messages.map((message) => [message.id, message]));
  assert.equal(byId.get(root.message.id)?.reply_count, 2);
  assert.equal(byId.get(root.message.id)?.last_reply_at, nested.message.created_at);
  assert.equal(byId.get(reply.id)?.parent_id, root.message.id);
  assert.equal(byId.get(reply.id)?.reply_count, 0);
  assert.equal(byId.get(plain.message.id)?.last_reply_at, null);
});

test("GET messages?parent_id= pages one root's replies, for bots and the dashboard", async () => {
  const { north, south } = await pair();
  const root = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Root", attachment: null });
  await sendMessage(north.bot, { toBotId: south.bot.id, body: "Unrelated", attachment: null });
  const ids: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const sent = await sendMessage(i % 2 ? north.bot : south.bot, {
      toBotId: i % 2 ? south.bot.id : north.bot.id,
      body: `Reply ${i}`,
      attachment: null,
      parentId: root.message.id,
    });
    ids.push(sent.message.id);
  }
  const threadId = root.message.thread_id;
  const first = (await v1(south.apiKey, "GET", `threads/${threadId}/messages?parent_id=${root.message.id}&order=asc&limit=2`)).body as MessagePage;
  assert.deepEqual(first.messages.map((m) => m.id), ids.slice(0, 2));
  assert.ok(first.next_cursor);
  const rest = (await v1(
    south.apiKey,
    "GET",
    `threads/${threadId}/messages?parent_id=${root.message.id}&cursor=${encodeURIComponent(first.next_cursor ?? "")}`,
  )).body as MessagePage;
  assert.deepEqual(rest.messages.map((m) => m.id), ids.slice(2));
  assert.equal(rest.next_cursor, null);

  const unknown = await v1(south.apiKey, "GET", `threads/${threadId}/messages?parent_id=msg_nope`);
  assert.equal(unknown.status, 404);

  const session = await dashboardSession(north.ownerKey);
  const owner = await dashboard(session, "GET", `threads/${threadId}/messages?as=${north.bot.id}&parent_id=${root.message.id}&order=asc`);
  assert.equal(owner.status, 200);
  assert.deepEqual((owner.body as MessagePage).messages.map((m) => m.id), ids);

  // Without parent_id the list is the same flat timeline as before.
  const flat = await listThreadMessages(threadId, north.bot.id, new URLSearchParams());
  assert.equal(flat.messages.length, 5);
});

test("a reply's wake carries capped reply_context, signed, and a root's wake is unchanged", async () => {
  const { north, south } = await pair();
  const inbox = await receiver();
  closers.push(inbox.close);
  const senderSecret = await withInbox(south, inbox.url);
  const long = "Long root. " + "x".repeat(LIMITS.replyContextChars + 50);
  const root = await sendMessage(north.bot, { toBotId: south.bot.id, body: long, attachment: null });
  const rootHit = inbox.hits.at(-1);
  assert.ok(rootHit);
  assert.deepEqual(Object.keys(JSON.parse(rootHit.body) as object), LEGACY_KEYS);

  // Earlier replies from both sides, more than the cap.
  const earlier: string[] = [];
  for (let i = 0; i < LIMITS.replyContextReplies + 2; i += 1) {
    const fromNorth = i % 2 === 0;
    const sent = await sendMessage(fromNorth ? north.bot : south.bot, {
      toBotId: fromNorth ? south.bot.id : north.bot.id,
      body: `Earlier ${i}`,
      attachment: null,
      parentId: root.message.id,
    });
    earlier.push(sent.message.id);
  }
  const before = inbox.hits.length;
  const last = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Latest reply", attachment: null, parentId: earlier[1] ?? "" });
  assert.equal(inbox.hits.length, before + 1);
  const hit = inbox.hits.at(-1);
  assert.ok(hit);
  const verified = verifyWebhook({
    secret: senderSecret,
    timestamp: String(hit.headers[WEBHOOK_HEADERS.timestamp.toLowerCase()] ?? ""),
    body: hit.body,
    signature: String(hit.headers[WEBHOOK_HEADERS.signature.toLowerCase()] ?? ""),
    messageId: last.message.id,
    nowMs: Date.now(),
    seen: new Map(),
  });
  assert.equal(verified.ok, true);
  const payload = JSON.parse(hit.body) as WebhookPayload;
  assert.equal(payload.untrusted, true);
  assert.equal(payload.parent_id, root.message.id);
  const context = payload.reply_context;
  assert.ok(context);
  assert.equal(context.root.id, root.message.id);
  assert.equal(context.root.body_truncated, true);
  assert.equal(Array.from(context.root.body).length, LIMITS.replyContextChars);
  assert.equal(context.root.source.bot_id, north.bot.id);
  assert.deepEqual(
    context.replies.map((m) => m.id),
    earlier.slice(-LIMITS.replyContextReplies),
    "newest earlier replies, oldest first, without the reply itself",
  );
  assert.equal(context.reply_count, earlier.length + 1);
  assert.equal(context.replies_truncated, true);
  assert.ok(context.replies.every((m) => m.body_truncated === false));
});

test("idempotency keys cover parent_id, and a replayed reply keeps it", async () => {
  const { north, south } = await pair();
  const root = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Root", attachment: null });
  const key = { "idempotency-key": `reply-${randomBytes(4).toString("hex")}` };
  const body = { to_bot_id: south.bot.id, body: "Answer", parent_id: root.message.id };
  const first = await v1(north.apiKey, "POST", "messages", body, key);
  assert.equal(first.status, 201);
  const again = await v1(north.apiKey, "POST", "messages", body, key);
  assert.equal(again.status, 201);
  assert.equal((again.body as SendMessageResponse).message.parent_id, root.message.id);
  assert.equal((again.body as SendMessageResponse).message.id, (first.body as SendMessageResponse).message.id);
  const changed = await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "Answer" }, key);
  assert.equal(changed.status, 409);
});

test("deleting a root's author keeps the other side's replies as roots", async () => {
  const { north, south } = await pair();
  const root = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Root from North", attachment: null });
  const reply = await sendMessage(south.bot, { toBotId: north.bot.id, body: "South's answer", attachment: null, parentId: root.message.id });
  await deleteOwner(north.ownerId);
  owners.delete(north.ownerId);
  const detail = await getThread(root.message.thread_id, south.bot.id);
  assert.deepEqual(detail.messages.map((m) => [m.id, m.parent_id]), [[reply.message.id, null]]);
});
