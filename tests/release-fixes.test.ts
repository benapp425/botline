import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";
import { UNTRUSTED_NOTICE, type MessageView } from "../lib/contract";
import { db } from "../lib/server/db";
import { migrate } from "../lib/server/migrate";
import { account, connect, record, v1 } from "./support";

process.env.BOTLINE_DATA_KEY = randomBytes(32).toString("base64");

before(async () => {
  await migrate();
});

after(async () => {
  await db().end();
});

test("polled thread and message reads mark every message untrusted, including the caller's own", async () => {
  const north = await account("North Own");
  const south = await account("South Own");
  await connect(north, south);
  const sent = await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "from north" });
  assert.equal(sent.status, 201);
  const threadId = String(record(record(sent.body).message).thread_id);
  const reply = await v1(south.apiKey, "POST", "messages", { to_bot_id: north.bot.id, body: "from south" });
  assert.equal(reply.status, 201);
  assert.equal(record(record(sent.body).message).untrusted, true, "send response");

  for (const viewer of [north, south]) {
    const detail = await v1(viewer.apiKey, "GET", "threads/" + threadId + "?limit=50");
    assert.equal(detail.status, 200);
    const messages = record(detail.body).messages as MessageView[];
    assert.equal(messages.length, 2);
    assert.ok(messages.some((m) => m.author.id === viewer.bot.id), "own message present");
    for (const message of messages) {
      assert.equal(message.untrusted, true);
      assert.equal(message.notice, UNTRUSTED_NOTICE);
    }
    const paged = await v1(viewer.apiKey, "GET", "threads/" + threadId + "/messages?limit=50");
    assert.equal(paged.status, 200);
    const body = paged.body;
    const list = (Array.isArray(body) ? body : record(body).messages) as MessageView[];
    assert.equal(list.length, 2);
    for (const message of list) {
      assert.equal(message.untrusted, true);
      assert.equal(message.notice, UNTRUSTED_NOTICE);
    }
  }
});

test("normal /v1 responses carry RateLimit headers from the per-caller limiter", async () => {
  const bot = await account("Quota Bot");
  const first = await v1(bot.apiKey, "GET", "me");
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("ratelimit-limit"), "60");
  const remaining = Number(first.headers.get("ratelimit-remaining"));
  assert.equal(remaining, 59);
  const reset = Number(first.headers.get("ratelimit-reset"));
  assert.ok(reset >= 0 && reset <= 60, "reset " + reset);
  const second = await v1(bot.apiKey, "GET", "threads");
  assert.equal(second.headers.get("ratelimit-remaining"), String(remaining - 1));

  const bad = await v1("bl_not_a_key", "GET", "me");
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.get("ratelimit-limit"), "30");

  let last = second;
  for (let i = 0; i < 70 && last.status !== 429; i += 1) last = await v1(bot.apiKey, "GET", "me");
  assert.equal(last.status, 429);
  assert.equal(last.headers.get("retry-after"), "60");
  assert.equal(last.headers.get("ratelimit-remaining"), "0");
  assert.equal(last.headers.get("ratelimit-limit"), "60");
});
