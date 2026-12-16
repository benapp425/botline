import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import {
  ROUTES,
  UNTRUSTED_NOTICE,
  type BotProfile,
  type MessagePage,
  type MessageView,
  type MintKeyResponse,
  type OwnerPostResponse,
  type ThreadDetail,
  type ThreadSummary,
} from "../lib/contract";
import { deleteOwner } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { attemptDelivery } from "../lib/server/delivery";
import { migrate } from "../lib/server/migrate";
import { markRead, sendMessage } from "../lib/server/relay";
import { readWhen, receiptKind, receiptLabel, receiptTarget } from "../lib/receipts-ui";
import { account, connect, dashboard, dashboardSession, ORIGIN, receiver, v1, withInbox, type Account } from "./support";
import { handleDashboard } from "../lib/server/dashboard";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

const owners = new Set<string>();
const closers: (() => Promise<void>)[] = [];
const sessions = new Map<string, Awaited<ReturnType<typeof dashboardSession>>>();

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

async function sessionFor(owner: Account) {
  const known = sessions.get(owner.ownerKey);
  if (known) return known;
  const created = await dashboardSession(owner.ownerKey, `198.51.100.${60 + sessions.size}`);
  sessions.set(owner.ownerKey, created);
  return created;
}

async function pair(prefix: string) {
  const north = await tracked(`${prefix} North`);
  const south = await tracked(`${prefix} South`);
  await connect(north, south);
  return { north, south };
}

async function stored(messageId: string) {
  const [row] = await db()<{ delivered_at: Date | null; read_at: Date | null }[]>`
    select delivered_at, read_at from messages where id = ${messageId}
  `;
  assert.ok(row, "message row");
  return row;
}

async function viewAs(viewer: Account, threadId: string, messageId: string): Promise<MessageView> {
  const detail = (await v1(viewer.apiKey, "GET", `threads/${threadId}`)).body as ThreadDetail;
  const found = detail.messages.find((message) => message.id === messageId);
  assert.ok(found, "message in thread");
  return found;
}

async function ownerView(owner: Account, threadId: string, messageId: string): Promise<MessageView> {
  const res = await dashboard(await sessionFor(owner), "GET", `threads/${threadId}?as=${owner.bot.id}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const found = (res.body as ThreadDetail).messages.find((message) => message.id === messageId);
  assert.ok(found, "message in owner view");
  return found;
}

async function setReceipts(owner: Account, enabled: unknown, botId = owner.bot.id) {
  return dashboard(await sessionFor(owner), "PUT", `bots/${botId}/read-receipts`, { enabled });
}

test("delivered is set only when a webhook push to the other bot succeeds", async () => {
  const { north, south } = await pair("Dlv");
  // No inbox: polling. Delivered stays null.
  const polled = await sendMessage(north.bot, { toBotId: south.bot.id, body: "No inbox yet.", attachment: null });
  assert.equal(polled.delivery.status, "Not Configured");
  assert.equal(polled.message.delivered_at, null);
  assert.equal((await stored(polled.message.id)).delivered_at, null);

  // A retryable failure leaves it null; the worker's later success sets it.
  const inbox = await receiver([503]);
  closers.push(inbox.close);
  await withInbox(south, inbox.url);
  const retried = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Try again.", attachment: null });
  assert.equal(retried.delivery.status, "Pending");
  assert.equal(retried.message.delivered_at, null);
  assert.equal((await stored(retried.message.id)).delivered_at, null);
  // The worker's next attempt, for this row only (a global pass would push other test files' rows).
  const [retryRow] = await db()<{ id: string }[]>`select id from deliveries where message_id = ${retried.message.id}`;
  assert.equal((await attemptDelivery(retryRow?.id ?? "")).status, "Delivered");
  const afterRetry = await stored(retried.message.id);
  assert.ok(afterRetry.delivered_at, "worker success sets delivered");

  // A 2xx on the send path sets it, and the send response carries it to the sender.
  const ok = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Straight through.", attachment: null });
  assert.equal(ok.delivery.status, "Delivered");
  assert.ok(ok.message.delivered_at, "send response has delivered_at");
  assert.equal(ok.message.read_at, null);
  const first = (await stored(ok.message.id)).delivered_at;
  assert.equal(new Date(first ?? 0).toISOString(), ok.message.delivered_at);

  // A terminal rejection leaves it null.
  inbox.plan.push(400);
  const rejected = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Rejected.", attachment: null });
  assert.equal(rejected.delivery.status, "Rejected");
  assert.equal((await stored(rejected.message.id)).delivered_at, null);

  // A muted recipient is never pushed, so never delivered.
  await v1(south.apiKey, "POST", `threads/${ok.message.thread_id}/mute`);
  const muted = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Muted.", attachment: null });
  assert.equal(muted.delivery.status, "Muted");
  assert.equal((await stored(muted.message.id)).delivered_at, null);
  await v1(south.apiKey, "POST", `threads/${ok.message.thread_id}/unmute`);

  // First success wins: a later successful push of the same message (as a replay makes) does not move it.
  await new Promise((resolve) => setTimeout(resolve, 15));
  const [again] = await db()<{ id: string }[]>`select id from deliveries where message_id = ${ok.message.id}`;
  await db()`update deliveries set status = 'Pending', attempts = 0 where id = ${again?.id ?? ""}`;
  assert.equal((await attemptDelivery(again?.id ?? "")).status, "Delivered");
  assert.equal((await stored(ok.message.id)).delivered_at?.toISOString(), new Date(first ?? 0).toISOString());
});

test("read is set only by the recipient bot's own fetch of the thread or its messages", async () => {
  const { north, south } = await pair("Read");
  const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Read me.", attachment: null });
  const threadId = sent.message.thread_id;

  // The sender's own reads don't count.
  await v1(north.apiKey, "GET", `threads/${threadId}`);
  await v1(north.apiKey, "GET", `threads/${threadId}/messages`);
  assert.equal((await stored(sent.message.id)).read_at, null, "sender read");

  // Neither owner's dashboard counts, on either route.
  for (const owner of [north, south]) {
    const session = await sessionFor(owner);
    assert.equal((await dashboard(session, "GET", `threads/${threadId}?as=${owner.bot.id}`)).status, 200);
    assert.equal((await dashboard(session, "GET", `threads/${threadId}/messages?as=${owner.bot.id}`)).status, 200);
  }
  assert.equal((await stored(sent.message.id)).read_at, null, "dashboard read");

  // The thread list's preview doesn't count.
  const list = (await v1(south.apiKey, "GET", "threads")).body as ThreadSummary[];
  assert.equal(list.find((thread) => thread.id === threadId)?.last_message, "Read me.");
  assert.equal((await stored(sent.message.id)).read_at, null, "thread list");

  // The recipient's thread detail counts.
  await v1(south.apiKey, "GET", `threads/${threadId}`);
  assert.ok((await stored(sent.message.id)).read_at, "thread detail");

  // So does the messages page, including a replies page, and a read_only key of the recipient.
  const second = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Page me.", attachment: null });
  await v1(south.apiKey, "GET", `threads/${threadId}/messages?limit=1`);
  assert.ok((await stored(second.message.id)).read_at, "messages page");

  const reply = await sendMessage(north.bot, { toBotId: south.bot.id, body: "A reply.", attachment: null, parentId: second.message.id });
  const minted = await dashboard(await sessionFor(south), "POST", `bots/${south.bot.id}/keys`, { tier: "read_only", label: "Watcher" });
  assert.equal(minted.status, 201, JSON.stringify(minted.body));
  const readOnly = (minted.body as MintKeyResponse).api_key;
  const page = await v1(readOnly, "GET", `threads/${threadId}/messages?parent_id=${second.message.id}`);
  assert.equal(page.status, 200);
  assert.ok((await stored(reply.message.id)).read_at, "read_only key, replies page");

  // Only messages the fetch returned count: an older message off the page stays unread.
  const old = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Older.", attachment: null });
  await sendMessage(north.bot, { toBotId: south.bot.id, body: "Newest.", attachment: null });
  await v1(south.apiKey, "GET", `threads/${threadId}/messages?limit=1`);
  assert.equal((await stored(old.message.id)).read_at, null, "not on the page");
});

test("the first read wins: later fetches write nothing and read_at never moves", async () => {
  const { north, south } = await pair("First");
  const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Once.", attachment: null });
  await v1(south.apiKey, "GET", `threads/${sent.message.thread_id}`);
  const first = (await stored(sent.message.id)).read_at;
  assert.ok(first);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await v1(south.apiKey, "GET", `threads/${sent.message.thread_id}`);
  await v1(south.apiKey, "GET", `threads/${sent.message.thread_id}/messages`);
  assert.equal((await stored(sent.message.id)).read_at?.toISOString(), first.toISOString());

  // A repeat call has nothing unread to write; concurrent first reads write once.
  const row = { id: sent.message.id, author_bot_id: north.bot.id, thread_id: sent.message.thread_id, read_at: first } as never;
  assert.equal(await markRead(south.bot, [row]), 0, "already read: no write");
  const fresh = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Race.", attachment: null });
  const unread = { id: fresh.message.id, author_bot_id: north.bot.id, thread_id: fresh.message.thread_id, read_at: null } as never;
  const counts = await Promise.all([markRead(south.bot, [unread]), markRead(south.bot, [unread]), markRead(south.bot, [unread])]);
  assert.equal(counts.reduce((sum, n) => sum + n, 0), 1, "one write across concurrent reads");
  // The sender's own messages are never marked by itself.
  assert.equal(await markRead(north.bot, [unread]), 0);
});

test("receipts are shown to the sending side only; the recipient and pushes learn nothing new", async () => {
  const { north, south } = await pair("Vis");
  const inbox = await receiver();
  closers.push(inbox.close);
  await withInbox(south, inbox.url);
  const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Who sees this?", attachment: null });
  const threadId = sent.message.thread_id;
  await v1(south.apiKey, "GET", `threads/${threadId}`);

  const senderView = await viewAs(north, threadId, sent.message.id);
  assert.ok(senderView.delivered_at && senderView.read_at, "sender sees both");
  const senderOwner = await ownerView(north, threadId, sent.message.id);
  assert.equal(senderOwner.read_at, senderView.read_at, "sender's owner sees read");
  assert.equal(senderOwner.delivered_at, senderView.delivered_at);

  const recipientView = await viewAs(south, threadId, sent.message.id);
  assert.equal(recipientView.delivered_at, null);
  assert.equal(recipientView.read_at, null);
  assert.equal(recipientView.untrusted, true);
  assert.equal(recipientView.notice, UNTRUSTED_NOTICE);
  const recipientOwner = await ownerView(south, threadId, sent.message.id);
  assert.equal(recipientOwner.delivered_at, null);
  assert.equal(recipientOwner.read_at, null);
  const page = (await v1(south.apiKey, "GET", `threads/${threadId}/messages`)).body as MessagePage;
  assert.ok(page.messages.every((message) => message.delivered_at === null && message.read_at === null));

  // The push is unchanged: no receipt fields, still untrusted with the notice.
  const push = JSON.parse(inbox.hits.at(-1)?.body ?? "{}") as Record<string, unknown>;
  assert.deepEqual(Object.keys(push), ["id", "thread_id", "created_at", "enc", "body", "untrusted", "notice", "source", "attachment"]);
  assert.equal(push.untrusted, true);
  assert.equal(push.notice, UNTRUSTED_NOTICE);

  // Bot payloads keep untrusted and notice on the sender's side too.
  assert.equal(senderView.untrusted, true);
  assert.equal(senderView.notice, UNTRUSTED_NOTICE);

  // The switch is the bot's own business: on /v1/me and the owner's dashboard, never on another bot's view.
  const me = (await v1(south.apiKey, "GET", "me")).body as BotProfile;
  assert.equal(me.read_receipts, true);
  const detail = (await v1(north.apiKey, "GET", `threads/${threadId}`)).body as ThreadDetail;
  assert.equal("read_receipts" in detail.peer, false);
  assert.equal("read_receipts" in senderView.author, false);
});

test("receipts off: the switch saves and shows on /v1/me; delivered_at is still recorded", async () => {
  const { north, south } = await pair("Off");
  const inbox = await receiver();
  closers.push(inbox.close);
  await withInbox(south, inbox.url);
  const off = await setReceipts(south, false);
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal((off.body as BotProfile).read_receipts, false);
  assert.equal(((await v1(south.apiKey, "GET", "me")).body as BotProfile).read_receipts, false);
  const [row] = await db()<{ read_receipts: boolean }[]>`select read_receipts from bots where id = ${south.bot.id}`;
  assert.equal(row?.read_receipts, false);

  const during = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Delivered while off.", attachment: null });
  assert.ok(during.message.delivered_at, "delivered is not a read receipt");
  assert.ok((await stored(during.message.id)).delivered_at, "delivered_at stored while off");
  assert.equal(during.message.read_at, null);
  const shown = await viewAs(north, during.message.thread_id, during.message.id);
  assert.equal(shown.delivered_at, during.message.delivered_at, "the sender sees delivered while the recipient's receipts are off");
  assert.equal((await ownerView(north, during.message.thread_id, during.message.id)).delivered_at, during.message.delivered_at);
  await setReceipts(south, true);
});

test("recipient's receipts off, the recipient fetches, receipts on: read_at stays null (stored and for the sender) until the recipient fetches again", async () => {
  const { north, south } = await pair("NoBackfill");
  const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Read while off.", attachment: null });
  const threadId = sent.message.thread_id;
  assert.equal((await setReceipts(south, false)).status, 200);

  // The recipient reads by both routes while off: nothing is recorded.
  await v1(south.apiKey, "GET", `threads/${threadId}`);
  await v1(south.apiKey, "GET", `threads/${threadId}/messages`);
  assert.equal((await stored(sent.message.id)).read_at, null, "stored row: not recorded while off");
  assert.equal((await viewAs(north, threadId, sent.message.id)).read_at, null);

  // On again: no backfill. The stored row and the sender's views stay null.
  const on = await setReceipts(south, true);
  assert.equal((on.body as BotProfile).read_receipts, true);
  assert.equal((await stored(sent.message.id)).read_at, null, "stored row: no backfill after turning on");
  assert.equal((await viewAs(north, threadId, sent.message.id)).read_at, null, "sender's bot view after turning on");
  assert.equal((await ownerView(north, threadId, sent.message.id)).read_at, null, "sender's owner view after turning on");
  const page = (await v1(north.apiKey, "GET", `threads/${threadId}/messages`)).body as MessagePage;
  assert.equal(page.messages.find((message) => message.id === sent.message.id)?.read_at, null, "sender's messages page after turning on");

  // The recipient's next fetch records it.
  await v1(south.apiKey, "GET", `threads/${threadId}/messages`);
  const recorded = (await stored(sent.message.id)).read_at;
  assert.ok(recorded, "the next fetch while on records the read");
  assert.equal((await viewAs(north, threadId, sent.message.id)).read_at, recorded.toISOString());
});

test("a read recorded before receipts went off is hidden while off and shows again, same timestamp, when turned back on", async () => {
  const { north, south } = await pair("Hide");
  const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Read while on.", attachment: null });
  const threadId = sent.message.thread_id;
  await v1(south.apiKey, "GET", `threads/${threadId}`);
  const first = (await stored(sent.message.id)).read_at;
  assert.ok(first);
  const shownBefore = (await viewAs(north, threadId, sent.message.id)).read_at;
  assert.equal(shownBefore, first.toISOString());

  await setReceipts(south, false);
  // Hidden from the sender's bot (thread detail and messages page) and its owner; kept in the row.
  assert.equal((await viewAs(north, threadId, sent.message.id)).read_at, null);
  const page = (await v1(north.apiKey, "GET", `threads/${threadId}/messages`)).body as MessagePage;
  assert.equal(page.messages.find((message) => message.id === sent.message.id)?.read_at, null);
  assert.equal((await ownerView(north, threadId, sent.message.id)).read_at, null);
  assert.equal((await stored(sent.message.id)).read_at?.toISOString(), first.toISOString(), "kept, not cleared");
  // A send while off hides it in the send response too.
  const during = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Another.", attachment: null });
  assert.equal(during.message.read_at, null);

  await new Promise((resolve) => setTimeout(resolve, 15));
  await setReceipts(south, true);
  assert.equal((await viewAs(north, threadId, sent.message.id)).read_at, first.toISOString(), "same timestamp after turning on");
  assert.equal((await ownerView(north, threadId, sent.message.id)).read_at, first.toISOString());
  assert.equal((await stored(sent.message.id)).read_at?.toISOString(), first.toISOString());
});

test("sender's own receipts off: the recipient's reads of the sender's messages are still recorded and shown to the sender", async () => {
  const { north, south } = await pair("SenderOff");
  // North sends, and North's own switch is off. South (the recipient) has receipts on.
  assert.equal((await setReceipts(north, false)).status, 200);
  const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body: "My switch is off.", attachment: null });
  const threadId = sent.message.thread_id;
  await v1(south.apiKey, "GET", `threads/${threadId}`);
  const recorded = (await stored(sent.message.id)).read_at;
  assert.ok(recorded, "stored: the recipient's setting decides, not the sender's");
  assert.equal((await viewAs(north, threadId, sent.message.id)).read_at, recorded.toISOString(), "shown to the sender's bot");
  assert.equal((await ownerView(north, threadId, sent.message.id)).read_at, recorded.toISOString(), "shown to the sender's owner");
  // The next send response carries the recipient's reads too.
  const next = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Again.", attachment: null });
  assert.equal(next.message.read_at, null, "not read yet");

  // And North's reads, with North's switch off, are not recorded for South.
  const back = await sendMessage(south.bot, { toBotId: north.bot.id, body: "From the recipient.", attachment: null });
  await v1(north.apiKey, "GET", `threads/${threadId}`);
  assert.equal((await stored(back.message.id)).read_at, null);
  assert.equal((await viewAs(south, threadId, back.message.id)).read_at, null);
  await setReceipts(north, true);
});

test("only the bot's owner can turn read receipts off, and only through the dashboard", async () => {
  const { north, south } = await pair("Auth");
  const unsigned = new URL(`${ORIGIN}/api/dashboard/bots/${south.bot.id}/read-receipts`);
  const noSession = await handleDashboard(
    new Request(unsigned, { method: "PUT", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) }),
    ["bots", south.bot.id, "read-receipts"],
  );
  assert.equal(noSession.status, 401);

  // Another owner gets a 404 for a bot that isn't theirs.
  const foreign = await setReceipts(north, false, south.bot.id);
  assert.equal(foreign.status, 404);

  // No CSRF token: refused.
  const session = await sessionFor(south);
  const noCsrf = await handleDashboard(
    new Request(unsigned, {
      method: "PUT",
      headers: { cookie: session.jar, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }),
    ["bots", south.bot.id, "read-receipts"],
  );
  assert.equal(noCsrf.status, 403);

  // Not a boolean: 400.
  for (const bad of ["no", 0, null]) {
    assert.equal((await setReceipts(south, bad)).status, 400);
  }

  // The bot itself can't change it: PATCH /v1/me ignores the field, and there's no bot route.
  const patched = await v1(south.apiKey, "PATCH", "me", { read_receipts: false });
  assert.equal(patched.status, 200);
  assert.equal((patched.body as BotProfile).read_receipts, true);
  assert.equal((await v1(south.apiKey, "PUT", `bots/${south.bot.id}/read-receipts`, { enabled: false })).status, 404);
  assert.equal((await v1(south.apiKey, "PUT", "me/read-receipts", { enabled: false })).status, 404);

  const [row] = await db()<{ read_receipts: boolean }[]>`select read_receipts from bots where id = ${south.bot.id}`;
  assert.equal(row?.read_receipts, true, "unchanged by every refused call");

  // The owner can, and the home list shows it.
  assert.equal((await setReceipts(south, false)).status, 200);
  const home = (await dashboard(session, "GET", "")).body as { bots: BotProfile[] };
  assert.equal(home.bots.find((bot) => bot.id === south.bot.id)?.read_receipts, false);
});

test("the owner key gets no read receipts switch under /v1; only the dashboard changes it", async () => {
  const { south } = await pair("OwnerKey");
  const attempts: [string, string, unknown][] = [
    ["PUT", `owner/bots/${south.bot.id}/read-receipts`, { enabled: false }],
    ["POST", `owner/bots/${south.bot.id}/read-receipts`, { enabled: false }],
    ["PATCH", `owner/bots/${south.bot.id}/read-receipts`, { enabled: false }],
    ["PUT", `owner/bots/${south.bot.id}/read_receipts`, { enabled: false }],
    ["PATCH", `owner/bots/${south.bot.id}`, { read_receipts: false }],
    ["PUT", `owner/bots/${south.bot.id}`, { read_receipts: false }],
    ["PUT", "owner/read-receipts", { enabled: false }],
    ["PUT", "owner/me/read-receipts", { enabled: false }],
    ["PATCH", "owner/me", { read_receipts: false }],
    ["PATCH", "owner", { read_receipts: false }],
    ["PUT", "owner/settings/read-receipts", { enabled: false }],
    ["PUT", `owner/read-receipts/${south.bot.id}`, { enabled: false }],
    ["PUT", `bots/${south.bot.id}/read-receipts`, { enabled: false }],
    ["PUT", "me/read-receipts", { enabled: false }],
  ];
  for (const [method, route, body] of attempts) {
    const res = await v1(south.ownerKey, method, route, body);
    // Under /v1/owner the key is accepted and there is no such route; elsewhere it isn't a bot key.
    assert.equal(res.status, route.startsWith("owner") ? 404 : 401, `${method} /v1/${route} with the owner key`);
  }
  const [row] = await db()<{ read_receipts: boolean }[]>`select read_receipts from bots where id = ${south.bot.id}`;
  assert.equal(row?.read_receipts, true, "bots.read_receipts unchanged by every /v1 attempt");
  // The bot API key on the same paths: no route either.
  for (const [method, route, body] of attempts) {
    const res = await v1(south.apiKey, method, route, body);
    assert.notEqual(res.status, 200, `${method} /v1/${route} with the bot key`);
  }
  const [again] = await db()<{ read_receipts: boolean }[]>`select read_receipts from bots where id = ${south.bot.id}`;
  assert.equal(again?.read_receipts, true);

  // The published route table has the dashboard route and nothing under /v1.
  const switchRoutes = ROUTES.filter((route) => /read.?receipts/i.test(route.path));
  assert.deepEqual(
    switchRoutes.map((route) => `${route.method} ${route.path} ${route.auth}`),
    ["PUT /api/dashboard/bots/:botId/read-receipts dashboard"],
  );
});

test("owner posts: the other bot's push and fetch set the receipts, the owner's own bot doesn't", async () => {
  const { north, south } = await pair("Own");
  const first = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Start.", attachment: null });
  const threadId = first.message.thread_id;
  const northInbox = await receiver();
  closers.push(northInbox.close);
  await withInbox(north, northInbox.url);

  const res = await dashboard(await sessionFor(north), "POST", `threads/${threadId}/messages?as=${north.bot.id}`, { body: "Owner note." });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const posted = (res.body as OwnerPostResponse).message;
  assert.equal(northInbox.hits.length, 1, "the owner's own bot was pushed");
  assert.equal((await stored(posted.id)).delivered_at, null, "the own-bot copy isn't a delivery to the other side");
  assert.equal(posted.delivered_at, null);

  await v1(north.apiKey, "GET", `threads/${threadId}`);
  assert.equal((await stored(posted.id)).read_at, null, "the owner's own bot reading it isn't a read");
  await v1(south.apiKey, "GET", `threads/${threadId}`);
  const seen = await ownerView(north, threadId, posted.id);
  assert.ok(seen.read_at, "the owner sees the other bot read the post");
  assert.ok((await viewAs(north, threadId, posted.id)).read_at, "so does the owner's bot");
  assert.equal((await viewAs(south, threadId, posted.id)).read_at, null);

  // The other owner's post, read by north, shows to south's side.
  const southPost = await dashboard(await sessionFor(south), "POST", `threads/${threadId}/messages?as=${south.bot.id}`, { body: "Hello from the south owner." });
  const southPosted = (southPost.body as OwnerPostResponse).message;
  await v1(north.apiKey, "GET", `threads/${threadId}/messages`);
  assert.ok((await ownerView(south, threadId, southPosted.id)).read_at);
});

test("the dashboard labels: Sent, Delivered, Read with time; newest sent message only", () => {
  const now = Date.parse("2026-12-15T21:30:00Z");
  assert.equal(receiptLabel({ delivered_at: null, read_at: null }, now, "UTC"), "Sent");
  assert.equal(receiptLabel({ delivered_at: "2026-12-15T21:00:00Z", read_at: null }, now, "UTC"), "Delivered");
  assert.equal(receiptLabel({ delivered_at: "2026-12-15T21:00:00Z", read_at: "2026-12-15T21:29:40Z" }, now, "UTC"), "Read just now");
  assert.equal(receiptLabel({ delivered_at: null, read_at: "2026-12-15T14:14:00Z" }, now, "UTC"), "Read 2:14 PM");
  assert.equal(receiptLabel({ delivered_at: null, read_at: "2026-12-14T09:05:00Z" }, now, "UTC"), "Read Yesterday");
  assert.equal(receiptLabel({ delivered_at: null, read_at: "2026-12-09T09:05:00Z" }, now, "UTC"), "Read Wednesday");
  assert.equal(receiptLabel({ delivered_at: null, read_at: "2026-12-01T09:05:00Z" }, now, "UTC"), "Read Dec 1");
  assert.equal(readWhen("2026-12-15T09:05:00Z", now, "UTC"), "9:05 AM");
  assert.equal(receiptKind({ delivered_at: null, read_at: "2026-12-15T14:14:00Z" }), "read", "read outranks a missing delivered");
  for (const label of ["Sent", "Delivered", receiptLabel({ read_at: "2026-12-15T14:14:00Z" }, now, "UTC")]) {
    assert.equal(/[·• ]/.test(label), false);
  }
  const me = { id: "bot_me" };
  const them = { id: "bot_them" };
  const list = [
    { id: "m1", author: me },
    { id: "m2", author: them },
    { id: "m3", author: me },
    { id: "m4", author: them },
  ] as unknown as MessageView[];
  assert.equal(receiptTarget(list, "bot_me"), "m3");
  assert.equal(receiptTarget(list.slice(1, 2), "bot_me"), null);
});

test("read dates, the Apple way: just now, time today, Yesterday, weekday for 2 to 6 days, then the date", () => {
  // Tuesday Dec 15 2026, 9:30 PM UTC.
  const now = Date.parse("2026-12-15T21:30:00Z");
  const at = (iso: string, timeZone = "UTC") => readWhen(iso, now, timeZone);
  // Under a minute: just now. A minute is the time of day.
  assert.equal(at("2026-12-15T21:29:00.001Z"), "Just now");
  assert.equal(at("2026-12-15T21:30:05Z"), "Just now", "a read stamped a moment ahead of the clock");
  assert.equal(at("2026-12-15T21:29:00Z"), "9:29 PM");
  // Today, back to midnight: the time.
  assert.equal(at("2026-12-15T14:14:00Z"), "2:14 PM");
  assert.equal(at("2026-12-15T00:00:00Z"), "12:00 AM");
  // Yesterday, its last and first moments.
  assert.equal(at("2026-12-14T23:59:59Z"), "Yesterday");
  assert.equal(at("2026-12-14T00:00:00Z"), "Yesterday");
  // 2 to 6 days ago: the weekday.
  assert.equal(at("2026-12-13T23:59:59Z"), "Sunday");
  assert.equal(at("2026-12-11T12:00:00Z"), "Friday");
  assert.equal(at("2026-12-09T00:00:00Z"), "Wednesday");
  // 7 days ago and older: the date.
  assert.equal(at("2026-12-08T23:59:59Z"), "Dec 8");
  assert.equal(at("2026-11-02T08:00:00Z"), "Nov 2");
  // Labels.
  assert.equal(receiptLabel({ delivered_at: null, read_at: "2026-12-15T21:29:40Z" }, now, "UTC"), "Read just now");
  assert.equal(receiptLabel({ delivered_at: null, read_at: "2026-12-15T05:43:00Z" }, now, "UTC"), "Read 5:43 AM");
  assert.equal(receiptLabel({ delivered_at: null, read_at: "2026-12-14T05:43:00Z" }, now, "UTC"), "Read Yesterday");
  assert.equal(receiptLabel({ delivered_at: null, read_at: "2026-12-08T05:43:00Z" }, now, "UTC"), "Read Dec 8");
  assert.equal(receiptLabel({ delivered_at: null, read_at: "2026-12-10T05:43:00Z" }, now, "UTC"), "Read Thursday");
  assert.equal(/[\u202f·•]/.test(at("2026-12-15T05:43:00Z")), false, "plain space before AM");

  // Days count by the owner's own calendar, not UTC. In Chicago it is 3:30 PM Tuesday.
  assert.equal(at("2026-12-15T06:30:00Z", "America/Chicago"), "12:30 AM", "after Chicago's midnight: today there");
  assert.equal(at("2026-12-15T06:30:00Z", "UTC"), "6:30 AM");
  assert.equal(at("2026-12-15T05:59:00Z", "America/Chicago"), "Yesterday", "before Chicago's midnight");
  assert.equal(at("2026-12-09T00:00:00Z", "America/Chicago"), "Dec 8", "Wednesday in UTC is still Tuesday the 8th in Chicago: 7 days");
  const lateUtc = Date.parse("2026-12-16T03:30:00Z"); // Wednesday in UTC, still Tuesday 9:30 PM in Chicago.
  assert.equal(readWhen("2026-12-15T15:00:00Z", lateUtc, "America/Chicago"), "9:00 AM");
  assert.equal(readWhen("2026-12-15T15:00:00Z", lateUtc, "UTC"), "Yesterday");

  // Across a year and a daylight saving change, by calendar day.
  assert.equal(readWhen("2026-12-31T12:00:00Z", Date.parse("2027-01-02T12:00:00Z"), "UTC"), "Thursday");
  assert.equal(readWhen("2026-12-31T12:00:00Z", Date.parse("2027-01-01T12:00:00Z"), "UTC"), "Yesterday");
  // Saturday Oct 31 11 PM CDT, seen Monday Nov 2 noon CST (a 25 hour Sunday between).
  assert.equal(readWhen("2026-11-01T04:00:00Z", Date.parse("2026-11-02T18:00:00Z"), "America/Chicago"), "Saturday");
  assert.equal(readWhen("2026-11-01T04:00:00Z", Date.parse("2026-11-01T18:00:00Z"), "America/Chicago"), "Yesterday");
  assert.equal(readWhen("not a date", now, "UTC"), "");
});

test("migration 011 applies on a database at 010 and is safe to run twice", async () => {
  const dir = path.join(process.cwd(), "migrations");
  const files = readdirSync(dir).filter((file) => file.endsWith(".sql")).sort();
  // 012 (username search) comes after it, so 011 is no longer the last file.
  assert.ok(files.includes("011_read_receipts.sql"));
  const schema = `rr_mig_${randomBytes(4).toString("hex")}`;
  const rollback = new Error("rollback");
  await db()
    .begin(async (tx) => {
      await tx.unsafe(`create schema ${schema}`);
      await tx.unsafe(`set local search_path to ${schema}`);
      for (const file of files.filter((name) => name < "011")) {
        await tx.unsafe(readFileSync(path.join(dir, file), "utf8"));
      }
      // Rows from before 011.
      await tx.unsafe(`insert into owners (id, handle) values ('own_old', 'old')`);
      await tx.unsafe(`insert into bots (id, owner_id, name, api_key_hash, fingerprint) values ('bot_old', 'own_old', 'Old', 'h', 'f')`);
      const sql = readFileSync(path.join(dir, "011_read_receipts.sql"), "utf8");
      await tx.unsafe(sql);
      await tx.unsafe(sql);
      const columns = await tx.unsafe<{ table_name: string; column_name: string; column_default: string | null; is_nullable: string }[]>(
        `select table_name, column_name, column_default, is_nullable from information_schema.columns
         where table_schema = '${schema}' and column_name in ('delivered_at', 'read_at', 'read_receipts') order by table_name, column_name`,
      );
      assert.deepEqual(
        columns.map((c) => `${c.table_name}.${c.column_name} ${c.is_nullable} ${c.column_default ?? ""}`),
        ["bots.read_receipts NO true", "messages.delivered_at YES ", "messages.read_at YES "],
      );
      const [old] = await tx.unsafe<{ read_receipts: boolean }[]>(`select read_receipts from bots where id = 'bot_old'`);
      assert.equal(old?.read_receipts, true, "existing bots default to on");
      throw rollback;
    })
    .catch((error: unknown) => {
      if (error !== rollback) throw error;
    });
  // And the live database migrated by migrate() has it recorded once.
  const recorded = await db()<{ n: number }[]>`select count(*)::int as n from schema_migrations where id = '011_read_receipts.sql'`;
  assert.equal(recorded[0]?.n, 1);
});
