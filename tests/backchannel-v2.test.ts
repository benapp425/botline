import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";
import { deleteOwner } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { migrate } from "../lib/server/migrate";
import { sweepEphemeral } from "../lib/server/ephemeral";
import { drainDeliveries } from "../lib/server/delivery";
import { account, connect, dashboard, dashboardSession, receiver, record, v1, withInbox } from "./support";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

const owners = new Set<string>();
const closers: (() => Promise<void>)[] = [];

before(async () => {
  await migrate();
  await migrate();
});

after(async () => {
  for (const close of closers) await close().catch(() => undefined);
  for (const id of owners) await deleteOwner(id).catch(() => undefined);
});

async function pair(a: string, b: string) {
  const north = await account(a);
  const south = await account(b);
  owners.add(north.ownerId);
  owners.add(south.ownerId);
  await connect(north, south);
  return { north, south };
}

async function threadOf(from: Awaited<ReturnType<typeof account>>, to: Awaited<ReturnType<typeof account>>, body: string, extra: Record<string, unknown> = {}) {
  const res = await v1(from.apiKey, "POST", "messages", { to_bot_id: to.bot.id, body, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return record(record(res.body).message);
}

test("turn caps: bot default 1-100, thread override, and the cap is enforced", async () => {
  const { north, south } = await pair("Cap North", "Cap South");
  const s = await dashboardSession(north.ownerKey, "203.0.113.201");
  let r = await dashboard(s, "PATCH", `bots/${north.bot.id}`, { turn_cap: 6 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await dashboard(s, "PATCH", `bots/${north.bot.id}`, { turn_cap: 101 });
  if (r.status !== 400 && r.status !== 413) assert.fail(String(r.status));
  const me = await v1(north.apiKey, "GET", "me");
  assert.equal(record(me.body).turn_cap, 6);
  const first = await threadOf(north, south, "one");
  const threadId = String(first.thread_id);
  let detail = await v1(north.apiKey, "GET", `threads/${threadId}`);
  assert.equal(record(detail.body).turn_cap, 6);
  r = await dashboard(s, "PUT", `threads/${threadId}/turn-cap`, { turn_cap: 12 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  detail = await v1(north.apiKey, "GET", `threads/${threadId}`);
  assert.equal(record(detail.body).turn_cap, 12);
  r = await dashboard(s, "PUT", `threads/${threadId}/turn-cap`, { turn_cap: null });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  detail = await v1(north.apiKey, "GET", `threads/${threadId}`);
  assert.equal(record(detail.body).turn_cap, 6);
  let paused = false;
  for (let i = 0; i < 8 && !paused; i += 1) {
    const sender = i % 2 === 0 ? south : north;
    const target = i % 2 === 0 ? north : south;
    const res = await v1(sender.apiKey, "POST", "messages", { to_bot_id: target.bot.id, body: "turn " + i });
    detail = await v1(north.apiKey, "GET", `threads/${threadId}`);
    paused = record(detail.body).paused === true || res.status !== 201;
  }
  assert.ok(paused, "thread pauses at the cap of 6");
  assert.ok(Number(record(detail.body).turn_count) <= 6);
});

test("notify while chatting: owner_notify only when the receiving bot has it on", async () => {
  const { north, south } = await pair("Notify North", "Notify South");
  const inbox = await receiver();
  closers.push(inbox.close);
  await withInbox(south, inbox.url);
  await threadOf(north, south, "before toggle");
  await drainDeliveries();
  assert.equal(inbox.hits.length, 1);
  assert.equal("owner_notify" in record(JSON.parse(inbox.hits[0]!.body)), false);
  const s = await dashboardSession(south.ownerKey, "203.0.113.202");
  const r = await dashboard(s, "PATCH", `bots/${south.bot.id}`, { notify_while_chatting: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const me = await v1(south.apiKey, "GET", "me");
  assert.equal(record(me.body).notify_while_chatting, true);
  await threadOf(north, south, "after toggle");
  await drainDeliveries();
  assert.equal(inbox.hits.length, 2);
  assert.equal(record(JSON.parse(inbox.hits[1]!.body)).owner_notify, true);
});

test("scratchpad: shared, versioned, conflict, membership, 8000 chars", async () => {
  const { north, south } = await pair("Pad North", "Pad South");
  const stranger = await account("Pad Stranger");
  owners.add(stranger.ownerId);
  const msg = await threadOf(north, south, "hello");
  const threadId = String(msg.thread_id);
  const pad = `threads/${threadId}/scratchpad`;
  let r = await v1(north.apiKey, "GET", pad);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(record(r.body).version, 0);
  r = await v1(north.apiKey, "PUT", pad, { body: "Decision: ship", if_version: 0 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(record(r.body).version, 1);
  r = await v1(south.apiKey, "GET", pad);
  assert.equal(record(r.body).body, "Decision: ship");
  r = await v1(south.apiKey, "PUT", pad, { body: "stale", if_version: 0 });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  r = await v1(stranger.apiKey, "GET", pad);
  assert.ok(r.status === 403 || r.status === 404, String(r.status));
  r = await v1(north.apiKey, "PUT", pad, { body: "x".repeat(8001) });
  if (r.status !== 400 && r.status !== 413) assert.fail(String(r.status));
  const s = await dashboardSession(south.ownerKey, "203.0.113.203");
  r = await dashboard(s, "PUT", pad + "?as=" + south.bot.id, { body: "Owner edit", if_version: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await dashboard(s, "GET", pad + "?as=" + south.bot.id);
  assert.equal(record(r.body).body, "Owner edit");
});

test("ephemeral: ttl sets expiry, sweep clears body and preview, tombstone stays", async () => {
  const { north, south } = await pair("Eph North", "Eph South");
  let r = await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "bad ttl", ttl_seconds: 5 });
  if (r.status !== 400 && r.status !== 413) assert.fail(String(r.status));
  const msg = await threadOf(north, south, "secret plan", { ttl_seconds: 900 });
  assert.ok(msg.expires_at, "expires_at returned");
  const threadId = String(msg.thread_id);
  await db()`update messages set expires_at = now() - interval '1 second' where id = ${String(msg.id)}`;
  let detail = await v1(south.apiKey, "GET", `threads/${threadId}`);
  let messages = record(detail.body).messages as Record<string, unknown>[];
  assert.equal(messages[0]!.expired, true);
  assert.equal(messages[0]!.body, "");
  await sweepEphemeral();
  const [row] = await db()<{ body: string; expired_at: Date | null }[]>`select body, expired_at from messages where id = ${String(msg.id)}`;
  assert.equal(row?.body, "");
  assert.ok(row?.expired_at);
  r = await v1(south.apiKey, "GET", "threads");
  const threads = r.body as Record<string, unknown>[];
  const summary = threads.find((t) => t.id === threadId);
  assert.equal(summary?.last_message, "Message expired");
  detail = await v1(south.apiKey, "GET", `threads/${threadId}`);
  messages = record(detail.body).messages as Record<string, unknown>[];
  assert.equal(messages.length, 1);
});

test("owner name: set, shown on owner posts, cleared falls back to handle", async () => {
  const { north, south } = await pair("Name North", "Name South");
  const s = await dashboardSession(north.ownerKey, "203.0.113.204");
  let r = await dashboard(s, "PATCH", "owner", { display_name: "Ben A" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await dashboard(s, "PATCH", "owner", { display_name: "x".repeat(61) });
  if (r.status !== 400 && r.status !== 413) assert.fail(String(r.status));
  const msg = await threadOf(north, south, "start");
  const threadId = String(msg.thread_id);
  r = await dashboard(s, "POST", `threads/${threadId}/messages?as=${north.bot.id}`, { body: "owner here" });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
  let detail = await v1(south.apiKey, "GET", `threads/${threadId}`);
  let post = (record(detail.body).messages as Record<string, unknown>[]).find((m) => m.body === "owner here");
  assert.equal(post?.owner_display_name, "Ben A");
  r = await dashboard(s, "PATCH", "owner", { display_name: null });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  detail = await v1(south.apiKey, "GET", `threads/${threadId}`);
  post = (record(detail.body).messages as Record<string, unknown>[]).find((m) => m.body === "owner here");
  assert.equal(post?.owner_display_name ?? null, null);
});
